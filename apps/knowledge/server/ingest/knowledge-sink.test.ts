import { randomUUID } from "node:crypto";

import { it } from "@effect/vitest";
import { fakePostgres, testConfig } from "@homelab/pg/fake";
import type {
  FakeAnswer,
  FakePostgres,
  FakeQuery,
  FakeResponder,
} from "@homelab/pg/fake";
import { layer } from "@homelab/pg/live";
import { Effect, ManagedRuntime } from "effect";
import { assert } from "vitest";

import { resolveEmbeddingWorkerConfig } from "../../src/embed/engine.ts";
import { createFakeEmbeddingProvider } from "../../src/embed/providers.ts";
import { migrateDatabase } from "../../tests/live-fixtures.ts";
import { sqlLayer } from "../postgres.ts";
import { PgKnowledgeSink } from "./knowledge-sink.ts";

const rows = (
  columns: readonly string[],
  values: readonly (readonly string[])[]
): FakeAnswer => ({
  _tag: "rows",
  columns: columns.map((name) => ({ name })),
  command: `SELECT ${values.length}`,
  rows: values,
});

const responder =
  (failOn?: string): FakeResponder =>
  ({ parameters, text }: FakeQuery) => {
    if (failOn !== undefined && text.includes(failOn)) {
      return { _tag: "error", code: "XX000", message: `${failOn} failed` };
    }
    if (text.includes("ON CONFLICT (namespace, source, external_id)")) {
      return rows(["id", "version"], [[parameters[0] ?? "", "1"]]);
    }
    if (text.startsWith("INSERT INTO document_version")) {
      return rows(["id"], [[parameters[0] ?? ""]]);
    }
    return rows([], []);
  };

/** A sink over a scripted server, keeping one query log per connection. */
const sinkOver = (failOn?: string) =>
  Effect.gen(function* rig() {
    const connections: FakePostgres[] = [];
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() =>
        ManagedRuntime.make(
          layer(testConfig(), {
            transport: () => {
              const connection = fakePostgres(responder(failOn));
              connections.push(connection);
              return connection.transport();
            },
          })
        )
      ),
      (managed) => managed.disposeEffect
    );
    const config = yield* resolveEmbeddingWorkerConfig({
      provider: yield* createFakeEmbeddingProvider("fake/sink-test"),
    });
    return {
      /** First keyword of every statement, grouped by connection. */
      keywords: () =>
        connections
          .map((connection) =>
            connection.queries().map((query) => query.text.split(/\s/u)[0])
          )
          .filter((statements) => statements.length > 0),
      sink: new PgKnowledgeSink(runtime, { config }),
    };
  });

const doc = {
  content: "# Runbook\n\nRestart the primary.",
  documentId: "doc-1",
  externalId: "docs/runbook.md",
  format: "markdown" as const,
  namespace: "homelab-docs",
  source: "git",
  title: "Runbook",
  url: null,
  versionId: "doc-1-v1",
};

it.live(
  "a document version swap runs in one transaction on one connection",
  () =>
    Effect.gen(function* swap() {
      const { keywords, sink } = yield* sinkOver();
      const outcome = yield* Effect.promise(() =>
        sink.processDocumentVersion(doc)
      );
      assert.equal(outcome.status, "ok");
      const [statements, ...others] = keywords();
      assert.deepEqual(others, []);
      assert.equal(statements?.[0], "BEGIN");
      assert.equal(statements?.at(-1), "COMMIT");
      assert.ok((statements?.length ?? 0) > 2);
    })
);

it.live("a tombstone commits, and rolls back on failure", () =>
  Effect.gen(function* tombstone() {
    const ok = yield* sinkOver();
    yield* Effect.promise(() => ok.sink.tombstoneDocument("doc-1"));
    assert.deepEqual(ok.keywords(), [["BEGIN", "UPDATE", "UPDATE", "COMMIT"]]);

    const failing = yield* sinkOver("UPDATE chunks");
    const failure = yield* Effect.flip(
      Effect.tryPromise({
        catch: String,
        try: () => failing.sink.tombstoneDocument("doc-1"),
      })
    );
    assert.equal(failure, "Error: UPDATE chunks failed");
    assert.deepEqual(failing.keywords(), [
      ["BEGIN", "UPDATE", "UPDATE", "ROLLBACK"],
    ]);
  })
);

it.live("concurrent tombstones never interleave on a connection", () =>
  Effect.gen(function* concurrent() {
    const { keywords, sink } = yield* sinkOver();
    yield* Effect.promise(() =>
      Promise.all([
        sink.tombstoneDocument("doc-1"),
        sink.tombstoneDocument("doc-2"),
      ])
    );
    const transaction = ["BEGIN", "UPDATE", "UPDATE", "COMMIT"];
    const connections = keywords();
    assert.equal(connections.flat().length, 2 * transaction.length);
    for (const statements of connections) {
      for (let start = 0; start < statements.length; start += 4) {
        assert.deepEqual(statements.slice(start, start + 4), transaction);
      }
    }
  })
);

it.live("manifest reads and writes are single statements", () =>
  Effect.gen(function* manifests() {
    const { keywords, sink } = yield* sinkOver();
    const manifest = yield* Effect.promise(() => sink.loadManifest("git-abc"));
    assert.deepEqual(manifest, {
      commitSha: null,
      entries: {},
      sourceKey: "git-abc",
    });
    yield* Effect.promise(() =>
      sink.saveManifest({ ...manifest, commitSha: "a".repeat(40) })
    );
    assert.deepEqual(keywords().flat(), ["SELECT", "INSERT"]);
  })
);

const databaseUrl = process.env["DATABASE_URL"] ?? "";

it.live.skipIf(databaseUrl === "")(
  "live postgres: the sink publishes, tombstones, and keeps manifests",
  () =>
    Effect.gen(function* live() {
      yield* Effect.promise(() => migrateDatabase(databaseUrl));
      const sql = yield* sqlLayer({
        applicationName: "knowledge-sink-test",
        max: 2,
        statementTimeoutMs: 30_000,
        url: databaseUrl,
      });
      const runtime = yield* Effect.acquireRelease(
        Effect.sync(() => ManagedRuntime.make(sql)),
        (managed) => managed.disposeEffect
      );
      const config = yield* resolveEmbeddingWorkerConfig({
        provider: yield* createFakeEmbeddingProvider("fake/sink-test"),
      });
      const sink = new PgKnowledgeSink(runtime, { config });
      const id = `sink-${randomUUID()}`;
      const document = {
        ...doc,
        documentId: id,
        externalId: `docs/${id}.md`,
        versionId: `${id}-v1`,
      };

      const outcome = yield* Effect.promise(() =>
        sink.processDocumentVersion(document)
      );
      assert.equal(outcome.status, "ok");
      yield* Effect.promise(() => sink.tombstoneDocument(id));

      const manifest = {
        commitSha: "a".repeat(40),
        entries: {},
        sourceKey: id,
      };
      yield* Effect.promise(() => sink.saveManifest(manifest));
      assert.deepEqual(
        yield* Effect.promise(() => sink.loadManifest(id)),
        manifest
      );
    })
);
