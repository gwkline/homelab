import { it } from "@effect/vitest";
import { KnowledgeClientError } from "@homelab/knowledge-client/errors";
import { KnowledgeClientFake } from "@homelab/knowledge-client/fake";
import { KnowledgeClient } from "@homelab/knowledge-client/knowledge-client";
import { Cause, Effect, Exit } from "effect";
import { assert } from "vitest";

const firstKnowledgeError = <A>(
  effect: Effect.Effect<A, KnowledgeClientError>
): Effect.Effect<KnowledgeClientError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof KnowledgeClientError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed failure"));
  });

it.live("the fake lists the seeded sources", () =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(KnowledgeClient, KnowledgeClientFake);
    const list = yield* client.listSources;
    assert.equal(list.length, 2);
    assert.equal(list[0]?.sourceId, "homelab-docs");
    assert.equal(list[1]?.currentJob?.status, "running");
  })
);

it.live("the fake hides superseded hits until they are requested", () =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(KnowledgeClient, KnowledgeClientFake);
    const current = yield* client.search({ query: "sync jobs" });
    assert.equal(current.results.length, 1);
    assert.equal(current.results[0]?.chunkId, "chunk-1");
    const all = yield* client.search({
      filters: { includeSuperseded: true },
      query: "sync jobs",
    });
    assert.equal(all.results.length, 2);
    assert.equal(all.results[1]?.version.status, "superseded");
  })
);

it.live("the fake turns a triggered sync into a succeeded job", () =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(KnowledgeClient, KnowledgeClientFake);
    const pending = yield* client.triggerSync("homelab-docs");
    assert.equal(pending.status, "pending");
    assert.equal(pending.sourceId, "homelab-docs");

    const finished = yield* client.syncJob(pending.jobId);
    assert.equal(finished.status, "succeeded");
    assert.equal(finished.documentsIngested, 3);
    assert.equal(finished.chunksIngested, 41);
  })
);

it.live("the fake keeps the typed errors of the live boundary", () =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(KnowledgeClient, KnowledgeClientFake);
    const unknownJob = yield* firstKnowledgeError(
      client.syncJob("sync-job-missing")
    );
    assert.equal(unknownJob.kind, "http");
    assert.equal(unknownJob.status, 404);

    const badId = yield* firstKnowledgeError(client.triggerSync("../etc"));
    assert.equal(badId.kind, "invalid-request");

    const blank = yield* firstKnowledgeError(client.search({ query: "  " }));
    assert.equal(blank.kind, "invalid-request");
  })
);
