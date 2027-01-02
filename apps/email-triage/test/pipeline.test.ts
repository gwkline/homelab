import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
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
  maxPerRun = 500,
  healthDir?: string
) =>
  runTriage({
    cap: 500,
    ...(healthDir === undefined ? {} : { healthDir }),
    maxPerRun,
    mode,
    stateDir,
  }).pipe(
    Effect.provide(gmail),
    Effect.provideService(Classifier, {
      classify: (messages) => Effect.sync(() => output(messages)),
    })
  );

const executorEnv = {
  EXECUTOR_TOKEN: "fixture-executor-pat",
  EXECUTOR_URL: "https://executor.example.test/mcp",
  TRIAGE_PERSONAL_ACCOUNT: "personal@example.test",
  TRIAGE_PERSONAL_ACCOUNT_ID: "private-account",
  TRIAGE_PERSONAL_ONLY: "true",
};

const workerWithEnv = (env: Record<string, string>) =>
  runTriageEntry([]).pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord(
          { TRIAGE_MODE: "dry-run", ...env },
          { preserveEmptyStrings: true }
        )
      )
    )
  );

it.live(
  "publishes only atomically replaced aggregate health in TRIAGE_HEALTH_DIR",
  () =>
    Effect.gen(function* () {
      const root = yield* dir;
      const stateDir = path.join(root, "private");
      const healthDir = path.join(root, "exporter", "aggregate");
      const healthPath = path.join(healthDir, "health.json");
      const { gmail } = fake();
      expect(
        yield* invoke(stateDir, gmail, "write", undefined, undefined, healthDir)
      ).toBe(0);
      const first = parse(healthDir, "health.json");
      expect(first).toEqual({
        lastAttemptAt: expect.any(String),
        lastSuccessAt: expect.any(String),
        outcome: "ok",
        version: 1,
      });
      const previous = yield* Effect.acquireRelease(
        Effect.sync(() => openSync(healthPath, "r")),
        (fd) => Effect.sync(() => closeSync(fd))
      );
      const previousHealth = readFileSync(healthPath, "utf-8");
      const state = readFileSync(path.join(stateDir, "worker.json"), "utf-8");
      expect(state).toContain("private-id");

      expect(
        yield* workerWithEnv({
          TRIAGE_HEALTH_DIR: healthDir,
          TRIAGE_STATE_DIR: stateDir,
        })
      ).toBe(1);
      expect(statSync(healthPath).ino).not.toBe(fstatSync(previous).ino);
      expect(readFileSync(previous, "utf-8")).toBe(previousHealth);
      expect(parse(healthDir, "health.json")).toEqual({
        ...(first as object),
        lastAttemptAt: expect.any(String),
        outcome: "scope",
      });
      expect(readdirSync(healthDir)).toEqual(["health.json"]);
      expect(readdirSync(stateDir).toSorted()).toEqual([
        ".worker.lock",
        "worker.json",
      ]);
      expect(readFileSync(path.join(stateDir, "worker.json"), "utf-8")).toBe(
        state
      );
    })
);

for (const [setting, env] of [
  ["unset", {}],
  ["empty", { TRIAGE_HEALTH_DIR: "" }],
] as const) {
  it.live(
    `falls back to private state when TRIAGE_HEALTH_DIR is ${setting}`,
    () =>
      Effect.gen(function* () {
        const stateDir = yield* dir;
        expect(
          yield* workerWithEnv({ ...env, TRIAGE_STATE_DIR: stateDir })
        ).toBe(1);
        expect(parse(stateDir, "health.json")).toMatchObject({
          outcome: "scope",
        });
      })
  );
}

it.live(
  "does not fall back to private state when the health path is invalid",
  () =>
    Effect.gen(function* () {
      const stateDir = yield* dir;
      expect(
        yield* workerWithEnv({
          TRIAGE_HEALTH_DIR: path.join(stateDir, ".worker.lock", "invalid"),
          TRIAGE_STATE_DIR: stateDir,
        })
      ).toBe(1);
      expect(readdirSync(stateDir)).toEqual([".worker.lock"]);
    })
);
const executorInventory = {
  accounts: [
    {
      health: { info: { email: executorEnv.TRIAGE_PERSONAL_ACCOUNT } },
      id: executorEnv.TRIAGE_PERSONAL_ACCOUNT_ID,
      method: "oauth",
    },
  ],
  apps: [{ id: "private-app", slug: "gmail" }],
  links: [
    { account: executorEnv.TRIAGE_PERSONAL_ACCOUNT_ID, app: "private-app" },
  ],
};
const decodeRpc = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.String,
      params: Schema.optionalKey(
        Schema.Struct({
          arguments: Schema.optionalKey(Schema.Struct({ code: Schema.String })),
        })
      ),
    })
  )
);
const encodeFixture = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const scopedExecutor = (
  options: {
    readonly context?: Response;
    readonly executionError?: Record<string, unknown>;
    readonly env?: Record<string, string>;
    readonly inventory?: Response;
    readonly search?: (code: string) => unknown;
  } = {}
) => {
  const calls: { authorization: string | undefined; url: string }[] = [];
  const queries: string[] = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      calls.push({
        authorization: request.headers.authorization,
        url: request.url,
      });
      let result: Response;
      if (request.url.endsWith("/api/context")) {
        result =
          options.context?.clone() ??
          Response.json({ organization: "org/private" });
      } else if (request.url.endsWith("/inventory")) {
        result = options.inventory?.clone() ?? Response.json(executorInventory);
      } else {
        const { method, params } = decodeRpc(
          request.body._tag === "Uint8Array" ? (request.body.text ?? "") : ""
        );
        if (method === "tools/call") {
          const code = params?.arguments?.code ?? "";
          queries.push(code);
          const logs = [
            encodeFixture(options.search?.(code) ?? { threads: [] }),
          ];
          result = Response.json({
            result: {
              content: [
                {
                  text: encodeFixture({
                    execution: options.executionError
                      ? { error: options.executionError, ok: false }
                      : { logs, ok: true },
                    status: "completed",
                  }),
                },
              ],
            },
          });
        } else {
          result = Response.json({ result: {} });
        }
      }
      return HttpClientResponse.fromWeb(request, result);
    })
  );
  const gmail = ExecutorGmail.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, http),
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({ ...executorEnv, ...options.env })
        )
      )
    )
  );
  return { calls, gmail, queries };
};

it.live(
  "fails closed without attestation, blocks Executor write mode and blocks direct writes",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      for (const mode of ["dry-run", "write"] as const) {
        const { calls, gmail } = scopedExecutor(
          mode === "dry-run" ? { env: { TRIAGE_PERSONAL_ONLY: "" } } : {}
        );
        expect(yield* invoke(folder, gmail, mode)).toBe(1);
        expect(calls).toEqual([]);
        expect(parse(folder, "health.json")).toMatchObject({
          lastSuccessAt: null,
          outcome: "scope",
        });
      }
      const executor = yield* Effect.service(GmailTransport).pipe(
        Effect.provide(scopedExecutor().gmail)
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
  "rejects unprovable or denied Executor preflight without starting the MCP session",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      for (const [options, outcome, callCount] of [
        [
          { env: { TRIAGE_PERSONAL_ACCOUNT: "other@example.test" } },
          "scope",
          2,
        ],
        [
          { env: { TRIAGE_PERSONAL_ACCOUNT_ID: "unknown-account" } },
          "scope",
          2,
        ],
        [{ context: Response.json({}) }, "scope", 1],
        [
          {
            inventory: Response.json({
              ...executorInventory,
              links: [...executorInventory.links, ...executorInventory.links],
            }),
          },
          "scope",
          2,
        ],
        [
          {
            inventory: Response.json({
              ...executorInventory,
              accounts: [
                ...executorInventory.accounts,
                { id: "private-other", method: "oauth" },
              ],
              links: [
                ...executorInventory.links,
                { account: "private-other", app: "private-app" },
              ],
            }),
          },
          "scope",
          2,
        ],
        [
          {
            inventory: Response.json({
              ...executorInventory,
              accounts: [{ ...executorInventory.accounts[0], health: {} }],
            }),
          },
          "scope",
          2,
        ],
        [
          {
            context: new Response(null, {
              headers: { location: "https://other.example.test/api/context" },
              status: 302,
            }),
          },
          "scope",
          1,
        ],
        [
          { context: new Response("private-context-error", { status: 401 }) },
          "auth",
          1,
        ],
        [
          {
            inventory: new Response("private-inventory-error", { status: 403 }),
          },
          "auth",
          2,
        ],
      ] as const) {
        const { calls, gmail, queries } = scopedExecutor(options);
        expect(yield* invoke(folder, gmail, "dry-run")).toBe(1);
        expect(parse(folder, "health.json")).toMatchObject({ outcome });
        expect(calls).toHaveLength(callCount);
        expect(queries).toEqual([]);
      }
      const logs = (yield* TestConsole.logLines).join("\n");
      expect(logs).not.toMatch(/private-|personal@example\.test|org\/private/u);
    }).pipe(Effect.provide(TestConsole.layer))
);

const thread = (messageId: string, second: number) => ({
  account: executorEnv.TRIAGE_PERSONAL_ACCOUNT,
  date: new Date(second * 1000).toISOString(),
  from: "private-from",
  labels: ["INBOX"],
  messageCount: 1,
  messageId,
  snippet: "private-snippet",
  subject: "private-subject",
  unread: true,
});

it.live(
  "rejects a missing or wrong response account before classification",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      for (const account of [
        undefined,
        "private-account",
        "other@example.test",
      ]) {
        const { gmail, queries } = scopedExecutor({
          search: () => ({
            threads: [
              thread("verified", 2000),
              { ...thread("unverified", 1900), account },
            ],
          }),
        });
        const output = () => {
          expect.unreachable("must not score an unverified mailbox");
        };
        expect(yield* invoke(folder, gmail, "dry-run", output)).toBe(1);
        expect(queries).toHaveLength(1);
        expect(parse(folder, "health.json")).toMatchObject({
          outcome: "scope",
        });
      }
    })
);

it.live("treats explicit MCP execute authorization failures as terminal", () =>
  Effect.gen(function* () {
    const folder = yield* dir;
    for (const [executionError, outcome, attempts] of [
      [
        {
          code: "CONNECTION_NOT_AUTHORIZED",
          message: "private-provider-error",
        },
        "auth",
        1,
      ],
      [{ message: "private-provider-error", status: 401 }, "auth", 1],
      [
        { kind: "AccountNotConnected", message: "private-provider-error" },
        "auth",
        1,
      ],
      [
        { message: "private-provider-error: 401 was not a structured status" },
        "error",
        2,
      ],
    ] as const) {
      const { gmail, queries } = scopedExecutor({ executionError });
      expect(yield* invoke(folder, gmail, "dry-run")).toBe(1);
      expect(queries).toHaveLength(attempts);
      expect(parse(folder, "health.json")).toMatchObject({ outcome });
    }
    expect((yield* TestConsole.logLines).join("\n")).not.toContain(
      "private-provider-error"
    );
  }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "scores account-scoped summaries, overlaps timestamp boundaries and durably dedupes",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const newest = { ...thread("recent", 2000), messageCount: 2 };
      const other = thread("other", 1900);
      const older = thread("older", 1800);
      const frontier = thread("frontier", 1700);
      const arrival = thread("arrival", 2100);
      let top = 0;
      const search = (code: string) => {
        if (code.includes("before:1901")) {
          return { threads: [other, older] };
        }
        if (code.includes("before:1801")) {
          return { threads: [older, frontier] };
        }
        if (code.includes("before:1701")) {
          return { threads: [frontier] };
        }
        top += 1;
        return { threads: top === 1 ? [newest, other] : [arrival, newest] };
      };
      const scored: string[][] = [];
      const output = (messages: readonly GmailMessage[]) => {
        scored.push(messages.map(({ id }) => id));
        expect(messages[0]?.labelIds).toEqual(["INBOX", "UNREAD"]);
        return batch(...messages.map(({ id }) => score(id)));
      };
      for (const [scoringCalls, boundary] of [
        [1, null],
        [2, 1901],
        [3, 1801],
        [3, 1701],
        [4, null],
      ] as const) {
        const { calls, gmail, queries } = scopedExecutor({ search });
        expect(yield* invoke(folder, gmail, "dry-run", output, 2)).toBe(0);
        expect(parse(folder, "health.json")).toMatchObject({ outcome: "ok" });
        expect(calls.slice(0, 2).map(({ url }) => url)).toEqual([
          "https://executor.example.test/api/context",
          "https://executor.example.test/api/organizations/org%2Fprivate/inventory",
        ]);
        expect(
          calls.every(
            ({ authorization, url }) =>
              authorization === `Bearer ${executorEnv.EXECUTOR_TOKEN}` &&
              new URL(url).origin === "https://executor.example.test"
          )
        ).toBe(true);
        expect(queries).toHaveLength(1);
        expect(queries[0]).toContain(
          'const filters = {"account":"private-account","max":2,"query":"is:unread in:inbox'
        );
        expect(queries[0]).toContain("tools.gmail.search(filters)");
        expect(queries[0]).not.toMatch(/readMessage|modify/u);
        expect(queries[0]?.includes("before:")).toBe(boundary !== null);
        if (boundary !== null) {
          expect(queries[0]).toContain(`before:${boundary}`);
        }
        expect(scored).toHaveLength(scoringCalls);
      }
      expect(scored).toEqual([
        ["recent", "other"],
        ["older"],
        ["frontier"],
        ["arrival"],
      ]);
      const lines = yield* TestConsole.logLines;
      const coverage = lines.filter(
        (line) =>
          typeof line === "string" && line.includes("triage_summary_coverage")
      );
      expect(coverage).toEqual(
        [
          [true, 1, 0, 2, 2],
          [true, 0, 1, 2, 1],
          [true, 0, 1, 2, 1],
          [false, 0, 1, 1, 0],
          [true, 1, 1, 2, 1],
        ].map(
          ([
            backlogRemaining,
            multiMessage,
            previouslyScored,
            returned,
            scoredCount,
          ]) =>
            encodeFixture({
              backlogRemaining,
              event: "triage_summary_coverage",
              multiMessage,
              previouslyScored,
              returned,
              scored: scoredCount,
              skipped: 0,
            })
        )
      );
      const logs = lines.join("\n");
      expect(logs).not.toMatch(
        /private-|personal@example\.test|org\/private|fixture-executor-pat|recent|frontier/u
      );
    }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "scores verified overlaps once and advances using only older summaries",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const known = { ...thread("private-known", 2400), messageCount: 2 };
      const unseen = { ...thread("private-unseen", 2250), messageCount: 3 };
      const boundary = thread("private-boundary", 2100);
      const scored: string[][] = [];
      const output = (messages: readonly GmailMessage[]) => {
        scored.push(messages.map(({ id }) => id));
        return batch(...messages.map(({ id }) => score(id)));
      };
      for (const [before, rows, cursor] of [
        [
          null,
          [
            known,
            thread("private-second", 2300),
            thread("private-third", 2200),
            boundary,
          ],
          "2101:scan",
        ],
        [
          2101,
          [known, unseen, boundary, thread("private-older", 1900)],
          "1901:scan",
        ],
        [1901, [known, unseen, thread("private-tail", 1800)], null],
      ] as const) {
        const { gmail, queries } = scopedExecutor({
          search: () => ({ threads: rows }),
        });
        expect(yield* invoke(folder, gmail, "dry-run", output, 4)).toBe(0);
        expect(queries).toHaveLength(1);
        if (before === null) {
          expect(queries[0]).not.toContain("before:");
        } else {
          expect(queries[0]).toContain(`before:${before}`);
        }
        expect(parse(folder, "worker.json")).toMatchObject({
          dryCursor: cursor,
        });
        expect(parse(folder, "health.json")).toMatchObject({ outcome: "ok" });
      }
      expect(scored).toEqual([
        [
          "private-known",
          "private-second",
          "private-third",
          "private-boundary",
        ],
        ["private-unseen", "private-older"],
        ["private-tail"],
      ]);
      const { gmail, queries } = scopedExecutor({
        env: { TRIAGE_PERSONAL_EVALUATION: "yes" },
        search: () => ({ threads: [known] }),
      });
      expect(yield* invoke(folder, gmail, "evaluation", output, 4)).toBe(0);
      expect(queries[0]).not.toContain("before:");
      expect(scored.at(-1)).toEqual(["private-known"]);
      expect(parse(folder, "worker.json")).toMatchObject({
        dryScored: scored.slice(0, 3).flat(),
        evaluationScored: ["private-known"],
      });
      expect((yield* TestConsole.logLines).join("\n")).not.toMatch(
        /private-|personal@example\.test/u
      );
    }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "reports a full overlap page as degraded and restarts without clearing dedupe",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const known = { ...thread("private-known", 2200), messageCount: 2 };
      const overlap = { ...thread("private-overlap", 2100), messageCount: 2 };
      const seed = scopedExecutor({
        search: () => ({ threads: [known, thread("private-seed", 2000)] }),
      });
      expect(yield* invoke(folder, seed.gmail, "dry-run", undefined, 2)).toBe(
        0
      );
      const page = scopedExecutor({
        search: () => ({ threads: [known, overlap] }),
      });
      expect(
        yield* invoke(folder, page.gmail, "dry-run", () => batch(), 2)
      ).toBe(1);
      expect(parse(folder, "worker.json")).toMatchObject({
        dryCursor: "2001:scan",
        dryScored: ["private-known", "private-seed"],
      });
      expect(yield* invoke(folder, page.gmail, "dry-run", undefined, 2)).toBe(
        1
      );
      expect(page.queries).toHaveLength(2);
      expect(page.queries.every((code) => code.includes("before:2001"))).toBe(
        true
      );
      expect(parse(folder, "worker.json")).toMatchObject({
        dryCursor: null,
        dryScored: ["private-known", "private-seed", "private-overlap"],
      });
      expect(parse(folder, "health.json")).toMatchObject({
        outcome: "degraded",
      });
      expect(yield* TestConsole.logLines).toContain(
        encodeFixture({
          backlogRemaining: true,
          event: "triage_summary_coverage",
          multiMessage: 2,
          previouslyScored: 1,
          returned: 2,
          scored: 1,
          skipped: 0,
        })
      );
      const restart = scopedExecutor({ search: () => ({ threads: [known] }) });
      expect(
        yield* invoke(
          folder,
          restart.gmail,
          "dry-run",
          () => {
            throw new Error("must not rescore after restarting");
          },
          2
        )
      ).toBe(0);
      expect(restart.queries[0]).not.toContain("before:");
    }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "retains the checkpoint when overlap pages violate ordering, identity or row validation",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const overlap = { ...thread("private-overlap", 2200), messageCount: 2 };
      const older = thread("private-older", 1900);
      const seed = scopedExecutor({
        search: () => ({ threads: [overlap, thread("private-seed", 2000)] }),
      });
      expect(yield* invoke(folder, seed.gmail, "dry-run", undefined, 2)).toBe(
        0
      );
      for (const [threads, outcome] of [
        [[{ ...overlap, messageCount: 1 }, older], "error"],
        [[older, overlap], "error"],
        [[overlap, { ...older, messageCount: 0 }], "error"],
        [[overlap, { ...older, messageId: overlap.messageId }], "error"],
        [
          [
            { ...overlap, account: executorEnv.TRIAGE_PERSONAL_ACCOUNT_ID },
            older,
          ],
          "scope",
        ],
      ] as const) {
        const { gmail, queries } = scopedExecutor({
          search: () => ({ threads }),
        });
        const classified: GmailMessage[] = [];
        expect(
          yield* invoke(
            folder,
            gmail,
            "dry-run",
            (messages) => {
              classified.push(...messages);
              return batch(...messages.map(({ id }) => score(id)));
            },
            2
          )
        ).toBe(1);
        expect(classified).toEqual([]);
        expect(queries).toHaveLength(outcome === "scope" ? 1 : 2);
        expect(queries.every((code) => code.includes("before:2001"))).toBe(
          true
        );
        expect(parse(folder, "health.json")).toMatchObject({ outcome });
        expect(parse(folder, "worker.json")).toMatchObject({
          dryCursor: "2001:scan",
          dryScored: ["private-overlap", "private-seed"],
        });
      }
    })
);

it.live(
  "counts ineligible summaries without scoring and rejects malformed search responses",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const partial = scopedExecutor({
        search: () => ({
          threads: [
            { ...thread("read", 2000), messageCount: 2, unread: false },
            { ...thread("not-inbox", 1900), labels: [] },
          ],
        }),
      });
      const unexpected = () => {
        throw new Error("must not score these summaries");
      };
      expect(yield* invoke(folder, partial.gmail, "dry-run", unexpected)).toBe(
        0
      );
      expect(parse(folder, "health.json")).toMatchObject({
        outcome: "ok",
      });
      expect(yield* TestConsole.logLines).toContain(
        encodeFixture({
          backlogRemaining: false,
          event: "triage_summary_coverage",
          multiMessage: 1,
          previouslyScored: 0,
          returned: 2,
          scored: 0,
          skipped: 2,
        })
      );
      for (const value of [
        {},
        { threads: [null] },
        { threads: [thread("duplicate", 2000), thread("duplicate", 1900)] },
      ]) {
        const { gmail } = scopedExecutor({ search: () => value });
        expect(yield* invoke(folder, gmail, "dry-run", unexpected)).toBe(1);
        expect(parse(folder, "health.json")).toMatchObject({
          outcome: "error",
        });
      }
    }).pipe(Effect.provide(TestConsole.layer))
);

it.live(
  "rejects partial scores and flags non-progressing or saturated searches",
  () =>
    Effect.gen(function* () {
      const folder = yield* dir;
      const page = { threads: [thread("first", 2000), thread("second", 2000)] };
      const first = scopedExecutor({ search: () => page });
      expect(
        yield* invoke(
          folder,
          first.gmail,
          "dry-run",
          () => batch(score("first")),
          2
        )
      ).toBe(1);
      expect(parse(folder, "health.json")).toMatchObject({
        outcome: "degraded",
      });
      expect(yield* invoke(folder, first.gmail, "dry-run", undefined, 2)).toBe(
        0
      );
      expect(first.queries[1]).not.toContain("before:");
      const saturated = scopedExecutor({ search: () => page });
      expect(
        yield* invoke(folder, saturated.gmail, "dry-run", undefined, 2)
      ).toBe(1);
      expect(saturated.queries[0]).toContain("before:2001");
      expect(parse(folder, "health.json")).toMatchObject({
        outcome: "degraded",
      });
      const stuck = scopedExecutor({ search: () => page });
      expect(yield* invoke(folder, stuck.gmail, "dry-run", undefined, 2)).toBe(
        1
      );
      expect(stuck.queries[0]).toContain("before:2000");
      expect(parse(folder, "health.json")).toMatchObject({ outcome: "error" });
      const tail = scopedExecutor();
      expect(yield* invoke(folder, tail.gmail, "dry-run", undefined, 2)).toBe(
        1
      );
      expect(parse(folder, "health.json")).toMatchObject({
        outcome: "degraded",
      });
      expect(parse(folder, "worker.json")).toMatchObject({ dryCursor: null });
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
          invoke(
            root,
            scopedExecutor({ env: { TRIAGE_PERSONAL_ONLY: "" } }).gmail,
            selected
          )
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
