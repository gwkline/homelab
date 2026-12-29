import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestConsole } from "effect/testing";
import { expect } from "vitest";
import { parse as parseYaml } from "yaml";

import { manifests } from "../../../deploy/email-triage/manifests.ts";
import { renderBase } from "../../../scripts/ci/render-manifests.ts";
import { Classifier } from "../src/classifier.ts";
import type { ClassifyOutput, GmailMessage } from "../src/domain.ts";
import { gmailFailure } from "../src/domain.ts";
import { connectExecutor, ExecutorGmail } from "../src/gmail/executor.ts";
import { OAuthGmail } from "../src/gmail/oauth.ts";
import { GmailTransport } from "../src/gmail/transport.ts";
import type { GmailTransportService } from "../src/gmail/transport.ts";
import { runTriageEntry } from "../src/main.ts";
import { runTriage } from "../src/pipeline.ts";
import type { TriageMode } from "../src/pipeline.ts";
import { acquireLease, releaseLease } from "../src/state.ts";

const dir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "triage-fixture-"))),
  (folder) =>
    Effect.sync(() => rmSync(folder, { force: true, recursive: true }))
);
const parse = (folder: string, file: string): unknown =>
  JSON.parse(readFileSync(path.join(folder, file), "utf-8"));
const score = (id: string, archive = 0.99, respond = 0.01) => ({
  failed: false,
  id,
  model_version: "neural-fixture",
  predicted: "archive",
  probabilities: { archive, respond },
});
const batch = (...predictions: readonly unknown[]): ClassifyOutput => ({
  count: predictions.length,
  degraded: false,
  model_version: "neural-fixture",
  ok: true,
  predictions,
});
const msg = (id: string): GmailMessage => ({
  from: "private-sender",
  id,
  labelIds: ["INBOX", "UNREAD"],
  snippet: "private-snippet",
  subject: id === "protected" ? "Security alert" : "private-subject",
});
const fake = (overrides: Partial<GmailTransportService> = {}) => {
  const writes: (readonly string[])[] = [];
  const pages: (string | null)[] = [];
  const transport: GmailTransportService = {
    batchModify: (ids) =>
      Effect.sync(() => {
        writes.push(ids);
      }),
    canWrite: true,
    labelsFor: (ids) =>
      Effect.succeed(ids.map((id) => ({ id, labels: ["UNREAD"] }))),
    listPage: (cursor) =>
      Effect.sync(() => {
        pages.push(cursor);
        return {
          ids: cursor === null ? ["private-id", "second"] : ["older"],
          next: cursor === null ? "older-page" : null,
        };
      }),
    metadata: (ids) => Effect.succeed(ids.map(msg)),
    verify: () => Effect.succeed("verified-fixture"),
    ...overrides,
  };
  return { gmail: Layer.succeed(GmailTransport, transport), pages, writes };
};
const invoke = <E>(
  stateDir: string,
  gmail: Layer.Layer<GmailTransport, E>,
  mode: TriageMode = "write",
  output = (messages: readonly GmailMessage[]) =>
    batch(...messages.map(({ id }) => score(id))),
  maxPerRun = 500
) =>
  runTriage({ cap: 500, maxPerRun, mode, stateDir }).pipe(
    Effect.provide(gmail),
    Effect.provideService(Classifier, {
      classify: (messages) => Effect.sync(() => output(messages)),
    })
  );

it.live(
  "fails closed before Executor fetching in both modes and blocks direct writes",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      for (const mode of ["dry-run", "write"] as const) {
        expect(yield* invoke(folder, ExecutorGmail, mode)).toBe(1);
        expect(parse(folder, "health.json")).toMatchObject({
          lastSuccessAt: null,
          outcome: "scope",
        });
      }
      const executor = yield* Effect.service(GmailTransport).pipe(
        Effect.provide(ExecutorGmail)
      );
      expect(executor.canWrite).toBe(false);
      expect((yield* Effect.result(executor.listPage(null, 1)))._tag).toBe(
        "Failure"
      );
      expect((yield* Effect.result(executor.metadata(["fixture"])))._tag).toBe(
        "Failure"
      );
      expect(
        (yield* Effect.result(executor.batchModify(["fixture"])))._tag
      ).toBe("Failure");
    })
);

it.live(
  "persists separate cursors across runs and never writes or trains in shadow/evaluation",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const { gmail, pages, writes } = fake();
      expect(yield* invoke(folder, gmail, "evaluation")).toBe(0);
      expect(parse(folder, "health.json")).toMatchObject({
        lastSuccessAt: null,
      });
      expect(yield* invoke(folder, gmail, "dry-run")).toBe(0);
      expect(yield* invoke(folder, gmail)).toBe(0);
      expect(yield* invoke(folder, gmail, "dry-run")).toBe(0);
      expect(yield* invoke(folder, gmail)).toBe(0);
      expect(yield* invoke(folder, gmail)).toBe(0);
      expect(pages).toEqual([
        null,
        null,
        null,
        "older-page",
        "older-page",
        null,
      ]);
      expect(writes).toEqual([["private-id", "second"], ["older"]]);
    })
);

it.live(
  "blocks the entire batch for partial, malformed, duplicate, fallback or degraded scores",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const { gmail, writes } = fake({
        listPage: () =>
          Effect.succeed({ ids: ["private-id", "second"], next: null }),
      });
      const valid = score("private-id");
      const second = score("second");
      for (const output of [
        batch(valid),
        batch(valid, {
          ...second,
          probabilities: { archive: "0.99", respond: 0.01 },
        }),
        batch(valid, {
          ...second,
          probabilities: { archive: 1.1, respond: 0.01 },
        }),
        batch(valid, valid),
        batch(valid, { ...second, degraded: true }),
        batch(valid, { ...second, predicted: "unrecognized" }),
        batch(valid, { ...second, model_version: "classical-fixture" }),
        batch(valid, { ...second, failed: true }),
        { ...batch(valid, second), degraded: true },
      ]) {
        expect(yield* invoke(folder, gmail, "write", () => output)).toBe(1);
        expect(parse(folder, "health.json")).toMatchObject({
          outcome: "degraded",
        });
      }
      expect(writes).toEqual([]);
    })
);

it.live("preserves strict thresholds, protections, and the hard cap", () =>
  Effect.gen(function* () {
    const folder = yield* dir;
    const { gmail, writes } = fake({
      listPage: (_, limit) =>
        Effect.sync(() => {
          expect(limit).toBe(50);
          return {
            ids: ["archive-edge", "respond-edge", "protected", "safe"],
            next: null,
          };
        }),
    });
    expect(
      yield* invoke(folder, gmail, "write", () =>
        batch(
          score("archive-edge", 0.9),
          score("respond-edge", 0.99, 0.05),
          score("protected"),
          score("safe")
        )
      )
    ).toBe(0);
    expect(writes).toEqual([["safe"]]);
  })
);

it.live(
  "reconciles a persisted ambiguous attempt before listing or retrying any write",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      let readbackWorks = false;
      const { gmail, pages, writes } = fake({
        labelsFor: (ids) =>
          Effect.sync(() =>
            readbackWorks ? ids.map((id) => ({ id, labels: ["UNREAD"] })) : []
          ),
      });
      expect(yield* invoke(folder, gmail)).toBe(1);
      expect(parse(folder, "worker.json")).toMatchObject({
        pending: [{ id: "private-id" }, { id: "second" }],
      });
      readbackWorks = true;
      expect(yield* invoke(folder, gmail)).toBe(0);
      expect(writes).toEqual([["private-id", "second"]]);
      expect(pages).toEqual([null]);
      expect(parse(folder, "worker.json")).toMatchObject({
        audit: [
          { id: "private-id", status: "attempted" },
          { id: "second", status: "attempted" },
          { id: "private-id", status: "verified" },
          { id: "second", status: "verified" },
        ],
        pending: [],
      });
      expect(statSync(path.join(folder, "worker.json")).mode % 0o1000).toBe(
        0o600
      );
    })
);

it.live("quarantines an unverifiable mutation without blind retry", () =>
  Effect.gen(function* () {
    const folder = yield* dir;
    let attempts = 0;
    const { gmail } = fake({
      batchModify: () =>
        Effect.sync(() => {
          attempts += 1;
        }).pipe(Effect.andThen(gmailFailure("private-provider-error"))),
      labelsFor: (ids) =>
        Effect.succeed(ids.map((id) => ({ id, labels: ["INBOX"] }))),
      listPage: () => Effect.succeed({ ids: ["private-id"], next: null }),
    });
    expect(yield* invoke(folder, gmail)).toBe(1);
    expect(yield* invoke(folder, gmail)).toBe(0);
    expect(attempts).toBe(1);
    expect(parse(folder, "worker.json")).toMatchObject({
      audit: [{ status: "attempted" }, { status: "uncertain" }],
    });
  })
);

it.live("treats a lost UNREAD label as a verification failure", () =>
  Effect.gen(function* () {
    const folder = yield* dir;
    const { gmail, writes } = fake({
      labelsFor: (ids) => Effect.succeed(ids.map((id) => ({ id, labels: [] }))),
      listPage: () => Effect.succeed({ ids: ["private-id"], next: null }),
    });
    expect(yield* invoke(folder, gmail)).toBe(1);
    expect(writes).toEqual([["private-id"]]);
    expect(parse(folder, "health.json")).toMatchObject({ outcome: "error" });
    expect(parse(folder, "worker.json")).toMatchObject({
      audit: [{ status: "attempted" }, { status: "uncertain" }],
    });
  })
);

it.live(
  "backs off a transient read, then completes an empty page without classifying",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      let reads = 0;
      const { gmail, writes } = fake({
        listPage: () =>
          Effect.gen(function* () {
            reads += 1;
            if (reads === 1) {
              return yield* gmailFailure("transient fixture");
            }
            return { ids: [], next: null };
          }),
      });
      expect(
        yield* invoke(folder, gmail, "write", () => {
          throw new Error("classifier must not run on empty pages");
        })
      ).toBe(0);
      expect(reads).toBe(2);
      expect(writes).toEqual([]);
      expect(parse(folder, "health.json")).toMatchObject({
        lastSuccessAt: expect.any(String),
        outcome: "ok",
      });
    })
);

it.live(
  "excludes a second worker, atomically publishes health, and redacts terminal auth",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      let attempts = 0;
      const { gmail, pages } = fake({
        verify: () =>
          Effect.sync(() => {
            attempts += 1;
          }).pipe(
            Effect.andThen(
              gmailFailure("private-provider-error", { auth: true })
            )
          ),
      });
      const lease = yield* acquireLease(folder);
      expect(lease).not.toBeNull();
      try {
        expect(yield* invoke(folder, gmail)).toBe(0);
        expect(readdirSync(folder)).toEqual([".worker.lock"]);
      } finally {
        yield* releaseLease(lease);
      }
      expect(yield* invoke(folder, gmail)).toBe(1);
      expect(attempts).toBe(1);
      expect(pages).toEqual([]);
      expect(readdirSync(folder).toSorted()).toEqual([
        ".worker.lock",
        "health.json",
      ]);
      expect(parse(folder, "health.json")).toEqual({
        lastAttemptAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/u),
        lastSuccessAt: null,
        outcome: "auth",
        version: 1,
      });
      const logs = yield* TestConsole.logLines;
      expect(logs.join("\n")).toContain("outcome=auth");
      expect(logs.join("\n")).not.toContain("private-provider-error");
    }).pipe(Effect.provide(TestConsole.layer))
);

const fixtureEnv = {
  GMAIL_CLIENT_ID: "fixture-client",
  GMAIL_CLIENT_SECRET: "fixture-secret",
  GMAIL_REFRESH_TOKEN: "fixture-refresh",
  TRIAGE_PERSONAL_ACCOUNT: "personal@example.test",
  TRIAGE_PERSONAL_CONNECTION_SHA256: createHash("sha256")
    .update("fixture-client\0fixture-refresh")
    .digest("hex"),
  TRIAGE_PERSONAL_WRITES: "yes",
};
const oauth = (
  account = fixtureEnv.TRIAGE_PERSONAL_ACCOUNT,
  overrides: Record<string, string> = {},
  respond?: (url: URL) => Response | null
) => {
  const calls: { body: string; method: string; url: string }[] = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      calls.push({
        body:
          request.body._tag === "Uint8Array" ? (request.body.text ?? "") : "",
        method: request.method,
        url: request.url,
      });
      let response = respond?.(new URL(request.url)) ?? null;
      if (response !== null) {
        return HttpClientResponse.fromWeb(request, response);
      }
      if (request.url.endsWith("/token")) {
        response = Response.json({ access_token: "fixture-access" });
      } else if (request.url.includes("/profile")) {
        response = Response.json({ emailAddress: account });
      } else if (request.url.endsWith("/batchModify")) {
        response = new Response(null, { status: 204 });
      } else if (request.url.includes("format=minimal")) {
        response = Response.json({ id: "private-id", labelIds: ["UNREAD"] });
      } else if (request.url.includes("/messages/private-id")) {
        response = Response.json({
          id: "private-id",
          labelIds: ["INBOX", "UNREAD"],
          payload: {
            headers: [{ name: "From", value: "private-sender@example.test" }],
          },
          snippet: "private-snippet",
        });
      } else {
        response = Response.json({ messages: [{ id: "private-id" }] });
      }
      return HttpClientResponse.fromWeb(request, response);
    })
  );
  const gmail = OAuthGmail.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, http),
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({ ...fixtureEnv, ...overrides })
        )
      )
    )
  );
  return { calls, gmail };
};

it.live(
  "continues readback and clears a deleted message from a pending batch",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const started = oauth(undefined, {}, (url) => {
        if (url.pathname.endsWith("/messages")) {
          return Response.json({
            messages: [{ id: "deleted" }, { id: "private-id" }],
          });
        }
        if (url.searchParams.get("format") === "minimal") {
          return new Response(null, { status: 503 });
        }
        if (url.pathname.endsWith("/deleted")) {
          return Response.json({
            id: "deleted",
            labelIds: ["INBOX", "UNREAD"],
            payload: {
              headers: [{ name: "From", value: "fixture@example.test" }],
            },
          });
        }
        return null;
      });
      expect(yield* invoke(folder, started.gmail)).toBe(1);
      expect(parse(folder, "worker.json")).toMatchObject({
        pending: [{ id: "deleted" }, { id: "private-id" }],
      });

      const paused = oauth();
      expect(yield* invoke(folder, paused.gmail, "write", undefined, 0)).toBe(
        0
      );
      expect(paused.calls.some(({ url }) => url.includes("/messages"))).toBe(
        false
      );
      expect(parse(folder, "worker.json")).toMatchObject({
        pending: [{ id: "deleted" }, { id: "private-id" }],
      });

      const restarted = oauth(undefined, {}, (url) =>
        url.pathname.endsWith("/deleted") &&
        url.searchParams.get("format") === "minimal"
          ? new Response(null, { status: 404 })
          : null
      );
      expect(yield* invoke(folder, restarted.gmail)).toBe(0);
      expect(
        restarted.calls
          .filter(({ url }) => url.includes("/messages/"))
          .map(({ url }) => new URL(url).pathname.split("/").at(-1))
      ).toEqual(["deleted", "private-id"]);
      expect(parse(folder, "worker.json")).toMatchObject({
        audit: [
          { id: "deleted", status: "attempted" },
          { id: "private-id", status: "attempted" },
          { id: "deleted", status: "absent" },
          { id: "private-id", status: "verified" },
        ],
        pending: [],
      });
      restarted.calls.length = 0;
      expect(yield* invoke(folder, restarted.gmail)).toBe(0);
      expect(
        restarted.calls
          .filter(({ url }) => url.includes("/messages"))
          .map(({ url }) => new URL(url).pathname)
      ).toEqual(["/gmail/v1/users/me/messages"]);
    })
);

it.live("a zero limit makes no message calls in an approved write run", () =>
  Effect.gen(function* () {
    const folder = yield* dir;
    const { calls, gmail } = oauth();
    expect(yield* invoke(folder, gmail, "write", undefined, 0)).toBe(0);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      "/token",
      "/gmail/v1/users/me/profile",
    ]);
  })
);

it.live(
  "checks the exact approved OAuth grant and live profile before any message call",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const wrong = oauth("other@example.test");
      expect(yield* invoke(folder, wrong.gmail, "dry-run")).toBe(1);
      expect(wrong.calls).toHaveLength(2);
      expect(wrong.calls[1]?.url).toContain("/profile");
      expect(wrong.calls.some(({ url }) => url.includes("/messages"))).toBe(
        false
      );
      const unapproved = oauth(undefined, {
        GMAIL_REFRESH_TOKEN: "other-grant",
      });
      expect(yield* invoke(folder, unapproved.gmail)).toBe(1);
      expect(unapproved.calls).toEqual([]);
      const evalUnapproved = oauth();
      expect(yield* invoke(folder, evalUnapproved.gmail, "evaluation")).toBe(1);
      expect(evalUnapproved.calls).toEqual([]);
      const writeUnapproved = oauth(undefined, { TRIAGE_PERSONAL_WRITES: "" });
      expect(yield* invoke(folder, writeUnapproved.gmail)).toBe(1);
      expect(writeUnapproved.calls).toEqual([]);
      const evaluation = oauth(undefined, {
        TRIAGE_PERSONAL_EVALUATION: "yes",
      });
      expect(yield* invoke(folder, evaluation.gmail, "evaluation")).toBe(0);
      expect(
        evaluation.calls.filter(({ method }) => method === "POST")
      ).toHaveLength(1);
      const approved = oauth();
      expect(yield* invoke(folder, approved.gmail)).toBe(0);
      expect(approved.calls[1]?.url).toContain("/profile");
      expect(approved.calls[2]?.url).toContain("/messages?");
      const modify = approved.calls.find(({ url }) =>
        url.endsWith("/batchModify")
      );
      const body = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(modify?.body ?? "");
      expect(body).toEqual({
        ids: ["private-id"],
        removeLabelIds: ["INBOX"],
      });
      expect(approved.calls.at(-1)?.url).toContain("format=minimal");
      const logs = [
        ...(yield* TestConsole.logLines),
        ...(yield* TestConsole.errorLines),
      ].join("\n");
      for (const privateText of [
        "private-id",
        "private-snippet",
        "private-sender@example.test",
        "personal@example.test",
        "fixture-access",
      ]) {
        expect(logs).not.toContain(privateText);
      }
    }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "requires a valid explicit mode and lets the flag force shadow mode",
  () =>
    Effect.gen(function* () {
      const calls: TriageMode[] = [];
      const run = (mode: TriageMode) =>
        Effect.sync(() => {
          calls.push(mode);
          return 0;
        });
      const entry = (env: Record<string, string>, argv: readonly string[]) =>
        runTriageEntry(argv, run).pipe(
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))
          )
        );
      expect(yield* entry({}, [])).toBe(1);
      expect(yield* entry({ TRIAGE_MODE: "invalid" }, ["--dry-run"])).toBe(1);
      expect(yield* entry({ TRIAGE_MODE: "write" }, ["--dry-run"])).toBe(0);
      expect(yield* entry({ TRIAGE_MODE: "evaluation" }, [])).toBe(0);
      expect(calls).toEqual(["dry-run", "evaluation"]);
    })
);

it.live(
  "a freshly rendered suspended CronJob remains dry-run and fetches nothing",
  () =>
    Effect.gen(function* () {
      const root = yield* dir;
      const problems = yield* renderBase(
        root,
        "email-triage",
        manifests,
        "write"
      ).pipe(Effect.provide(NodeServices.layer));
      expect(problems).toEqual([]);
      const rendered = readFileSync(
        path.join(root, "deploy/email-triage/base/cronjob.yaml"),
        "utf-8"
      );
      expect(rendered).toBe(
        readFileSync(
          new URL(
            "../../../deploy/email-triage/base/cronjob.yaml",
            import.meta.url
          ),
          "utf-8"
        )
      );
      const cronjob = parseYaml(
        rendered
      ) as (typeof manifests)["cronjob.yaml"][number];
      expect(cronjob.spec.suspend).toBe(true);
      const [container] =
        cronjob.spec.jobTemplate.spec.template.spec.containers;
      expect(container?.name).toBe("triage");
      expect(container?.args).toEqual(["--dry-run"]);
      const mode = container?.env.find(
        ({ name }) => name === "TRIAGE_MODE"
      )?.value;
      expect(mode).toBe("dry-run");
      expect(
        yield* runTriageEntry(container?.args ?? [], (selected) =>
          invoke(root, ExecutorGmail, selected)
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({ TRIAGE_MODE: mode ?? "" })
            )
          )
        )
      ).toBe(1);
      expect(parse(root, "health.json")).toMatchObject({ outcome: "scope" });
    })
);

const rpcMethod = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String }))
);
it.live(
  "the shared Executor client rotates on the twentieth call and clears a missing session ID",
  () =>
    Effect.gen(function* () {
      const requests: (readonly [string, string | null])[] = [];
      const home = yield* dir;
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          const { method } = rpcMethod(
            request.body._tag === "Uint8Array" ? (request.body.text ?? "") : ""
          );
          requests.push([method, request.headers["mcp-session-id"] ?? null]);
          let response: Response;
          if (requests.length === 1) {
            response = new Response('data: {"result":{}}\n\n', {
              headers: {
                "content-type": "text/event-stream",
                "mcp-session-id": "sess-1",
              },
            });
          } else if (method === "notifications/initialized") {
            response = new Response("", { status: 202 });
          } else {
            response = Response.json({ result: {} });
          }
          return HttpClientResponse.fromWeb(request, response);
        })
      );
      const executor = yield* connectExecutor.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(HttpClient.HttpClient, client),
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({
                EXECUTOR_TOKEN: "tok-1",
                EXECUTOR_URL: "http://executor.test/mcp",
                HOME: home,
              })
            )
          )
        )
      );
      for (let call = 0; call < 20; call += 1) {
        yield* executor.callRaw("execute", {});
      }
      expect(requests).toEqual([
        ["initialize", null],
        ["notifications/initialized", "sess-1"],
        ...Array.from({ length: 19 }, () => ["tools/call", "sess-1"]),
        ["initialize", null],
        ["notifications/initialized", null],
        ["tools/call", null],
      ]);
    })
);
