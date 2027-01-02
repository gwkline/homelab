// @effect-diagnostics asyncFunction:off -- executes the generated sandbox program over fixture tools
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestConsole } from "effect/testing";
import { expect } from "vitest";

import { Classifier, SerialClassifierLive } from "../src/classifier.ts";
import type { ClassifyOutput, GmailMessage } from "../src/domain.ts";
import { ExecutorMessagesLive } from "../src/gmail/executor-messages.ts";
import { ExecutorGmail } from "../src/gmail/executor.ts";
import { StdoutSinkLive } from "../src/log.ts";
import { messageMode, runTriageEntry } from "../src/main.ts";
import { runMessageWorker } from "../src/message-worker.ts";
import { runTriage } from "../src/pipeline.ts";
import { acquireLease, releaseLease } from "../src/state.ts";

const folder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "raw-executor-"))),
  (dir) => Effect.sync(() => rmSync(dir, { force: true, recursive: true }))
);
const parse = (dir: string, name: string): unknown =>
  JSON.parse(readFileSync(path.join(dir, name), "utf-8"));
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const rpc = Schema.decodeUnknownSync(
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
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (tools: unknown, console: unknown) => Promise<void>;

const email = "private@example.test";
const account = "private-account";
const env = {
  EXECUTOR_TOKEN: "private-pat",
  EXECUTOR_URL: "https://executor.example.test/mcp",
  TRIAGE_PERSONAL_ACCOUNT: email,
  TRIAGE_PERSONAL_ACCOUNT_ID: account,
  TRIAGE_PERSONAL_ONLY: "true",
};
const message = (id: string) => ({ id, threadId: `private-thread-${id}` });
const archive = { archive: 0.96, "mark-read": 0.02, respond: 0.02 };
const hold = { archive: 0.93, "mark-read": 0.03, respond: 0.04 };
const prediction = (row: GmailMessage) => ({
  failed: false,
  id: row.id,
  model_version: "neural-fixture",
  predicted: row.id.startsWith("hold") ? "respond" : "archive",
  probabilities: row.id.startsWith("hold") ? hold : archive,
  threadId: row.threadId,
});
const output = (messages: readonly GmailMessage[]) => ({
  count: messages.length,
  model_version: "neural-fixture",
  ok: true,
  predictions: messages.map(prediction),
});

interface Arguments {
  readonly accountId: string;
  readonly input: {
    readonly body?: {
      readonly ids: readonly string[];
      readonly removeLabelIds: readonly string[];
    };
    readonly path: { readonly id?: string; readonly userId: string };
    readonly query?: Record<string, unknown>;
  };
}

const fixture = (dir: string) => {
  const calls: { args: Arguments; name: string }[] = [];
  const operations: string[] = [];
  const leaves = new Map<string, readonly string[]>();
  const listedLabels = new Map<string, readonly string[]>();
  const missingMetadata = new Set<string>();
  const readback = new Map<string, { status: number } | { threadId: string }>();
  const beforeLabelRead: { run?: (id: string) => void } = {};
  const inspectLabelRead = (id: string, format: unknown) => {
    if (format === "minimal" && !leaves.has(id)) {
      beforeLabelRead.run?.(id);
    }
  };
  const metadataReads: string[] = [];
  const snippets = new Map<string, unknown>();
  const hooks: { onInitialize?: () => void; onWriteProfile?: () => void } = {};
  const executorCode = (requestText: string) => {
    const { method, params } = rpc(requestText);
    if (method === "initialize") {
      operations.push(method);
      hooks.onInitialize?.();
    }
    return params?.arguments?.code;
  };
  const classifierTexts: string[] = [];
  const inference = { active: 0, peak: 0 };
  const state = {
    afterWrite: "ok",
    extraLink: false,
    prewriteChanged: false,
    profile: email,
    writeProfile: email,
  };
  const list = {
    page: (_token: unknown): unknown => ({
      messages: [message("allow"), message("hold")],
    }),
  };
  let profileCount = 0;
  const wrap =
    (name: string, tool: (args: Arguments["input"]) => unknown) =>
    (args: Arguments) => {
      calls.push({ args, name });
      operations.push(name);
      expect(args.accountId).toBe(account);
      expect(args.input.path.userId).toBe("me");
      return tool(args.input);
    };
  const users = {
    gmailUsersGetProfile: wrap("profile", () => {
      profileCount += 1;
      if (profileCount === 2) {
        hooks.onWriteProfile?.();
      }
      return {
        emailAddress: profileCount === 2 ? state.writeProfile : state.profile,
      };
    }),
    gmailUsersMessagesBatchModify: wrap("modify", ({ body }) => {
      const pending = parse(dir, "executor-messages.json");
      expect(pending).toMatchObject({
        pending: body?.ids.map((id) => ({
          ...message(id),
          labelIds: ["INBOX", "UNREAD", "IMPORTANT"],
          model: "neural-fixture",
          probabilities: archive,
          reason: "remove_INBOX_keep_UNREAD",
        })),
      });
      expect(json(pending)).not.toMatch(
        /private-snippet|private-sender|private-subject/u
      );
      for (const id of body?.ids ?? []) {
        leaves.set(
          id,
          state.afterWrite === "changed" ? ["UNREAD"] : ["UNREAD", "IMPORTANT"]
        );
      }
      if (state.afterWrite === "ambiguous") {
        throw new Error("private mutation response");
      }
    }),
    gmailUsersMessagesGet: wrap("get", ({ path: entry, query }) => {
      const id = entry.id ?? "";
      inspectLabelRead(id, query?.format);
      if (query?.format === "metadata" && missingMetadata.has(id)) {
        throw Object.assign(new Error("private gone"), { status: 404 });
      }
      if (leaves.has(id) && state.afterWrite === "absent") {
        throw Object.assign(new Error("private gone"), { status: 404 });
      }
      const row = {
        ...message(id),
        labelIds: leaves.get(id) ??
          listedLabels.get(id) ?? ["INBOX", "UNREAD", "IMPORTANT"],
      };
      if (query?.format !== "metadata") {
        const override = leaves.has(id) ? readback.get(id) : undefined;
        if (override && "status" in override) {
          throw Object.assign(new Error("private readback"), override);
        }
        if (override) {
          return { ...row, ...override };
        }
        return state.prewriteChanged
          ? { ...row, labelIds: ["INBOX", "UNREAD", "STARRED"] }
          : row;
      }
      metadataReads.push(id);
      return {
        ...row,
        payload: {
          body: { data: "private-body" },
          headers: [
            { name: "From", value: "private-sender" },
            { name: "Subject", value: "private-subject" },
          ],
        },
        snippet: snippets.has(id) ? snippets.get(id) : "private-snippet",
      };
    }),
    gmailUsersMessagesList: wrap("list", ({ query }) =>
      list.page(query?.pageToken)
    ),
  };
  const http = HttpClient.make((request) =>
    Effect.promise(async () => {
      let result: unknown = {};
      if (request.url.endsWith("/api/context")) {
        result = { organization: "private-org" };
      } else if (request.url.endsWith("/inventory")) {
        result = {
          accounts: [
            { health: { info: { email } }, id: account, method: "oauth" },
          ],
          apps: [{ id: "app", slug: "gmail" }],
          links: [
            { account, app: "app" },
            ...(state.extraLink ? [{ account: "other", app: "app" }] : []),
          ],
        };
      } else if (request.url.endsWith("/healthz")) {
        result = { ok: true };
      } else if (request.url.endsWith("/predict")) {
        const text =
          request.body._tag === "Uint8Array" ? (request.body.text ?? "") : "";
        classifierTexts.push(text);
        inference.active += 1;
        inference.peak = Math.max(inference.peak, inference.active);
        await Promise.resolve();
        inference.active -= 1;
        result = {
          label: "respond",
          model_version: "neural-fixture",
          probabilities: hold,
        };
      } else {
        const requestText =
          request.body._tag === "Uint8Array" ? (request.body.text ?? "") : "";
        const code = executorCode(requestText);
        if (code === undefined) {
          result = { result: {} };
        } else {
          const logs: string[] = [];
          const tools = {
            gmail: { api: { users }, search: () => ({ threads: [] }) },
          };
          await new AsyncFunction("tools", "console", code)(tools, {
            log: (line: string) => logs.push(line),
          });
          expect(logs.join("")).not.toMatch(
            /private-body|private mutation response/u
          );
          result = {
            result: {
              content: [
                {
                  text: json({
                    execution: { logs, ok: true },
                    status:
                      state.afterWrite === "pause" &&
                      code.includes("MessagesBatchModify")
                        ? "paused"
                        : "completed",
                  }),
                },
              ],
            },
          };
        }
      }
      return HttpClientResponse.fromWeb(request, Response.json(result));
    })
  );
  const dependencies = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, http),
    ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        ...env,
        CLASSIFIER_URL: "https://classifier.example.test/predict",
        EMAIL_CLASSIFIER_WORKERS: "8",
      })
    )
  );
  type Score = (messages: readonly GmailMessage[]) => ClassifyOutput;
  const classify = (score: Score) => ({
    classify: (messages: readonly GmailMessage[]) =>
      Effect.sync(() => score(messages)),
  });
  const run = (
    mode: "dry-run" | "write" = "write",
    cap = 1,
    score: Score = output
  ) =>
    runMessageWorker({ cap, maxPerRun: 16, mode, stateDir: dir }).pipe(
      Effect.provide(ExecutorMessagesLive.pipe(Layer.provide(dependencies))),
      Effect.provideService(Classifier, classify(score))
    );
  const legacy = runTriage({
    cap: 1,
    maxPerRun: 16,
    mode: "dry-run",
    stateDir: dir,
  }).pipe(
    Effect.provide(ExecutorGmail.pipe(Layer.provide(dependencies))),
    Effect.provideService(Classifier, classify(output))
  );
  const realClassifier = runMessageWorker({
    cap: 1,
    maxPerRun: 16,
    mode: "dry-run",
    stateDir: dir,
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ExecutorMessagesLive,
        SerialClassifierLive.pipe(Layer.provide(StdoutSinkLive))
      ).pipe(Layer.provide(dependencies))
    )
  );
  return {
    beforeLabelRead,
    calls,
    classifierTexts,
    hooks,
    inference,
    leaves,
    legacy,
    list,
    listedLabels,
    metadataReads,
    missingMetadata,
    operations,
    readback,
    realClassifier,
    run,
    snippets,
    state,
  };
};

it.effect(
  "uses raw account-scoped calls, respects the calibrated respond label, and archives only the verified exact message",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      expect(yield* f.run()).toBe(0);
      expect(f.calls.map(({ name }) => name)).toEqual([
        "profile",
        "list",
        "get",
        "get",
        "get",
        "profile",
        "get",
        "modify",
        "get",
      ]);
      expect(
        f.calls.find(({ name }) => name === "list")?.args.input.query
      ).toEqual({
        fields: "nextPageToken,messages(id,threadId),resultSizeEstimate",
        includeSpamTrash: false,
        maxResults: 16,
        q: "is:unread in:inbox",
      });
      expect(
        f.calls.find(({ name }) => name === "get")?.args.input.query
      ).toEqual({
        fields: "id,threadId,labelIds,snippet,payload/headers",
        format: "metadata",
        metadataHeaders: ["From", "Subject"],
      });
      expect(f.calls.find(({ name }) => name === "modify")?.args.input).toEqual(
        {
          body: { ids: ["allow"], removeLabelIds: ["INBOX"] },
          path: { userId: "me" },
        }
      );
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        audit: [{ id: "allow", outcome: "verified" }],
        pending: [],
      });
      f.leaves.set("allow", ["INBOX", "UNREAD", "IMPORTANT"]);
      expect(yield* f.run()).toBe(0);
      expect(f.calls.filter(({ name }) => name === "modify")).toHaveLength(1);
      const logs = (yield* TestConsole.logLines).join("\n");
      expect(logs).toContain(
        '"predicted":{"archive":1,"mark-read":0,"respond":1}'
      );
      expect(logs).toContain('"archived":1');
      expect(logs).not.toMatch(/private-|allow|IMPORTANT/u);
    })
);

it.effect(
  "accepts a health reply with no model version and a real calibrated predict reply",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      expect(yield* f.realClassifier).toBe(0);
      expect(f.classifierTexts).toHaveLength(2);
      expect(f.inference.peak).toBe(1);
      expect((yield* TestConsole.logLines).join("\n")).toContain('"respond":2');
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
    })
);

it.effect("scores a message with no snippet without stalling the scan", () =>
  Effect.gen(function* () {
    const f = fixture(yield* folder);
    f.snippets.set("allow", undefined);
    expect(yield* f.realClassifier).toBe(0);
    expect(f.classifierTexts.map((body) => JSON.parse(body).snippet)).toEqual([
      "",
      "private-snippet",
    ]);
  })
);

it.effect("rejects present non-string snippets", () =>
  Effect.gen(function* () {
    const f = fixture(yield* folder);
    for (const snippet of [null, 42, {}]) {
      f.snippets.set("allow", snippet);
      expect(yield* f.realClassifier).toBe(1);
    }
    expect(f.classifierTexts).toEqual([]);
  })
);

it.effect(
  "excludes omitted snippets from writes and still advances pagination",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.snippets.set("missing", undefined);
      f.snippets.set("security", "Security alert");
      f.list.page = (token) =>
        token === "older"
          ? { messages: [message("allow")] }
          : {
              messages: [message("missing"), message("security")],
              nextPageToken: "older",
            };
      expect(yield* f.run()).toBe(0);
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
      const logs = (yield* TestConsole.logLines).join("\n");
      expect(logs).toContain('"missingSnippet":1');
      expect(logs).toContain('"guard":1');
      expect(yield* f.run()).toBe(0);
      expect(
        f.calls
          .filter(({ name }) => name === "modify")
          .map(({ args }) => args.input.body?.ids)
      ).toEqual([["allow"]]);
    })
);

it.effect(
  "scores blank snippets in shadow but skips them in write mode and advances pagination",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      f.snippets.set("empty", "");
      f.snippets.set("spaces", "   ");
      f.list.page = (token) =>
        token === "older"
          ? { messages: [message("allow")] }
          : {
              messages: [message("empty"), message("spaces")],
              nextPageToken: "older",
            };
      expect(yield* f.realClassifier).toBe(0);
      expect(f.classifierTexts.map((body) => JSON.parse(body).snippet)).toEqual(
        ["", "   "]
      );
      expect(yield* f.run("write", 2)).toBe(0);
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
      const logs = (yield* TestConsole.logLines).join("\n");
      expect(logs).toContain('"missingSnippet":2');
      expect(yield* f.run("write", 2)).toBe(0);
      expect(
        f.calls
          .filter(({ name }) => name === "modify")
          .map(({ args }) => args.input.body?.ids)
      ).toEqual([["allow"]]);
    })
);

it.effect(
  "scores invisible Unicode snippets in shadow but skips them in write mode",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      f.snippets.set("next-line", "\u0085");
      f.snippets.set("zero-width", "\u200B");
      f.snippets.set("joiner", "\u2060");
      f.snippets.set("mixed", "\u0085 \u200B\u2060");
      f.snippets.set("allow", "\u200Bprivate-snippet\u2060");
      f.list.page = (token) =>
        token === "older"
          ? { messages: [message("allow")] }
          : {
              messages: ["next-line", "zero-width", "joiner", "mixed"].map(
                message
              ),
              nextPageToken: "older",
            };
      expect(yield* f.realClassifier).toBe(0);
      expect(f.classifierTexts.map((body) => JSON.parse(body).snippet)).toEqual(
        ["\u0085", "\u200B", "\u2060", "\u0085 \u200B\u2060"]
      );
      expect(yield* f.run("write", 4)).toBe(0);
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
      expect((yield* TestConsole.logLines).join("\n")).toContain(
        '"missingSnippet":4'
      );
      expect(yield* f.run("write", 4)).toBe(0);
      expect(
        f.calls
          .filter(({ name }) => name === "modify")
          .map(({ args }) => args.input.body?.ids)
      ).toEqual([["allow"]]);
    })
);

it.effect("refreshes the singleton canary after profile reverification", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const f = fixture(dir);
    f.list.page = () => ({ messages: [message("allow")] });
    f.hooks.onWriteProfile = () => {
      f.listedLabels.set("allow", ["INBOX", "UNREAD", "IMPORTANT", "STARRED"]);
    };
    expect(yield* f.run("write", 1)).toBe(1);
    expect(f.calls.map(({ name }) => name)).toEqual([
      "profile",
      "list",
      "get",
      "get",
      "profile",
      "get",
    ]);
    expect(parse(dir, "health.json")).toMatchObject({ outcome: "degraded" });
    expect(existsSync(path.join(dir, "executor-messages.json"))).toBe(false);
  })
);

it.effect("drops an earlier message starred during a later precheck", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const f = fixture(dir);
    f.list.page = () => ({ messages: [message("first"), message("second")] });
    f.beforeLabelRead.run = (id) => {
      if (id === "second") {
        f.listedLabels.set("first", [
          "INBOX",
          "UNREAD",
          "IMPORTANT",
          "STARRED",
        ]);
      }
    };
    expect(yield* f.run("write", 2)).toBe(0);
    expect(
      f.calls
        .filter(({ name }) => name === "modify")
        .map(({ args }) => args.input.body?.ids)
    ).toEqual([["second"]]);
    expect(parse(dir, "executor-messages.json")).toMatchObject({
      audit: [{ id: "second", outcome: "verified" }],
      pending: [],
    });
    expect((yield* TestConsole.logLines).join("\n")).toContain('"changed":1');
  })
);

it.effect(
  "rotates before the final labels when mutation would be the twentieth call",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.list.page = () => ({
        messages: [
          message("first"),
          message("second"),
          ...Array.from({ length: 11 }, (_, index) => message(`hold-${index}`)),
        ],
      });
      let handshakes = 0;
      f.hooks.onInitialize = () => {
        handshakes += 1;
        if (handshakes === 2) {
          f.listedLabels.set("first", [
            "INBOX",
            "UNREAD",
            "IMPORTANT",
            "STARRED",
          ]);
        }
      };
      expect(yield* f.run("write", 2)).toBe(0);
      expect(handshakes).toBe(2);
      expect(f.operations.slice(-6)).toEqual([
        "profile",
        "initialize",
        "get",
        "get",
        "modify",
        "get",
      ]);
      expect(
        f.calls
          .filter(({ name }) => name === "modify")
          .map(({ args }) => args.input.body?.ids)
      ).toEqual([["second"]]);
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        audit: [{ id: "second", outcome: "verified" }],
        pending: [],
      });
    })
);

it.effect(
  "does not record intent or mutate when the final label refresh fails",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.list.page = () => ({ messages: [message("first"), message("second")] });
      let firstReads = 0;
      f.beforeLabelRead.run = (id) => {
        if (id !== "first") {
          return;
        }
        firstReads += 1;
        if (firstReads === 2) {
          throw Object.assign(new Error("synthetic unavailable"), {
            status: 503,
          });
        }
      };
      expect(yield* f.run("write", 2)).toBe(1);
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
      expect(existsSync(path.join(dir, "executor-messages.json"))).toBe(false);
    })
);

it.effect(
  "pages across runs, restarts expired tokens, and considers newly arrived and deferred messages",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.list.page = (token) => {
        if (token === "expired") {
          throw Object.assign(new Error("private expired token"), {
            status: 400,
          });
        }
        return {
          messages: [message("allow"), message("defer")],
          nextPageToken: "expired",
        };
      };
      expect(yield* f.run()).toBe(0);
      expect(yield* f.run()).toBe(1);
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "degraded" });
      f.list.page = (token) =>
        token === "next"
          ? { messages: [message("older")] }
          : {
              messages: [message("arrival"), message("defer")],
              nextPageToken: "next",
              resultSizeEstimate: 9000,
            };
      expect(yield* f.run()).toBe(0);
      expect(yield* f.run()).toBe(0);
      expect(yield* f.run()).toBe(0);
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        audit: ["allow", "arrival", "older", "defer"].map((id) => ({
          id,
          outcome: "verified",
        })),
      });
      expect(
        f.calls
          .filter(({ name }) => name === "list")
          .map(({ args }) => args.input.query?.pageToken)
      ).toEqual([undefined, "expired", undefined, "next", undefined]);
    })
);

it.effect(
  "blocks malformed predictions, wrong threads, partial batches and non-respond label contradictions",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      const cases = [
        { threadId: "other" },
        { id: "hold" },
        { model_version: "neural-different" },
        { probabilities: { archive: 0.96, respond: 0.04 } },
        { probabilities: { archive: 0.96, "mark-read": 0.02, respond: 0.04 } },
        { predicted: "mark-read" },
        { skipped: true },
        { degraded: true },
      ];
      for (const change of cases) {
        expect(
          yield* f.run("write", 1, (messages) => {
            const batch = output(messages);
            return {
              ...batch,
              predictions: batch.predictions.map((row) =>
                row.id === "allow" ? { ...row, ...change } : row
              ),
            };
          })
        ).toBe(1);
      }
      expect(
        yield* f.run("write", 1, (messages) => output(messages.slice(0, 1)))
      ).toBe(1);
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
    })
);

it.effect(
  "fails closed when labels change before mutation and rejects malformed or cycling pages",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.state.prewriteChanged = true;
      expect(yield* f.run()).toBe(1);
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "degraded" });
      expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
      f.state.prewriteChanged = false;
      f.list.page = () => ({ invalid: true });
      expect(yield* f.run("dry-run")).toBe(1);
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "error" });
      f.list.page = () => ({ messages: [], nextPageToken: "cycle" });
      expect(yield* f.run("dry-run")).toBe(0);
      expect(yield* f.run("dry-run")).toBe(1);
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        shadow: { tokens: [] },
      });
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "degraded" });
    })
);

it.effect(
  "reads every message after a batch and only rereads unresolved intent on restart",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const f = fixture(dir);
      f.list.page = () => ({ messages: [message("first"), message("second")] });
      f.readback.set("first", { status: 503 });
      expect(yield* f.run("write", 2)).toBe(1);
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        audit: [{ id: "second", outcome: "verified" }],
        pending: [{ id: "first" }],
      });
      expect((yield* TestConsole.logLines).join("\n")).toContain(
        '"archived":1'
      );
      f.leaves.delete("first");
      expect(yield* f.run("dry-run")).toBe(0);
      expect(f.metadataReads).toEqual(["first", "second"]);
      f.leaves.set("first", ["UNREAD", "IMPORTANT"]);
      f.readback.set("first", { threadId: "unexpected" });
      f.calls.length = 0;
      expect(yield* f.run("write", 2)).toBe(1);
      expect(f.calls.map(({ name }) => name)).toEqual(["profile", "get"]);
      expect(parse(dir, "executor-messages.json")).toMatchObject({
        audit: [
          { id: "second", outcome: "verified" },
          { id: "first", outcome: "uncertain" },
        ],
        pending: [],
      });
    })
);

it.effect(
  "skips only confirmed metadata absence and keeps coverage incomplete on other errors",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      f.list.page = (token) =>
        token === "older"
          ? { messages: [message("old")] }
          : {
              messages: [message("gone"), message("hold")],
              nextPageToken: "older",
            };
      f.missingMetadata.add("gone");
      expect(yield* f.run("dry-run")).toBe(0);
      expect(f.metadataReads).toEqual(["hold"]);
      f.snippets.set("old", 42);
      expect(yield* f.run("dry-run")).toBe(1);
      expect((yield* TestConsole.logLines).join("\n")).toContain('"absent":1');
      expect(
        (yield* TestConsole.logLines).findLast(
          (line) =>
            typeof line === "string" &&
            line.includes("triage_message_completion")
        )
      ).toContain('"backlog":true');
      f.snippets.delete("old");
      expect(yield* f.run("dry-run")).toBe(0);
      expect(f.metadataReads).toEqual(["hold", "old", "old"]);
    })
);

it.effect(
  "does not score protected or ineligible labels or bypass the text guard",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      const protectedLabels = ["STARRED", "SENT", "DRAFT", "SPAM", "TRASH"];
      for (const label of protectedLabels) {
        f.listedLabels.set(label, ["INBOX", "UNREAD", label]);
      }
      f.listedLabels.set("read", ["INBOX"]);
      f.listedLabels.set("outside", ["UNREAD"]);
      f.list.page = () => ({
        messages: [
          ...protectedLabels,
          "read",
          "outside",
          "security",
          "allow",
        ].map(message),
      });
      f.snippets.set("security", "Verify your identity");
      expect(yield* f.run("write", 50)).toBe(0);
      expect(
        f.calls.find(({ name }) => name === "modify")?.args.input.body?.ids
      ).toEqual(["allow"]);
      expect((yield* TestConsole.logLines).join("\n")).toContain('"scored":2');
    })
);

it.effect(
  "never retries an uncertain or paused mutation; reconciles a fresh read after restart",
  () =>
    Effect.gen(function* () {
      for (const scenario of ["ambiguous", "pause", "absent", "changed"]) {
        const dir = yield* folder;
        const f = fixture(dir);
        f.state.afterWrite = scenario;
        expect(yield* f.run()).toBe(1);
        if (scenario === "ambiguous" || scenario === "pause") {
          expect(parse(dir, "executor-messages.json")).toMatchObject({
            pending: [{ id: "allow" }],
          });
          expect(yield* f.run()).toBe(0);
        }
        let outcome = "verified";
        if (scenario === "absent") {
          outcome = "absent";
        } else if (scenario === "changed") {
          outcome = "uncertain";
        }
        expect(parse(dir, "executor-messages.json")).toMatchObject({
          audit: [{ id: "allow", outcome }],
          pending: [],
        });
        f.leaves.delete("allow");
        expect(yield* f.run()).toBe(0);
        expect(f.calls.filter(({ name }) => name === "modify")).toHaveLength(1);
      }
    })
);

it.effect("keeps legacy shadow state and shares the same exclusion lease", () =>
  Effect.gen(function* () {
    const dir = yield* folder;
    const f = fixture(dir);
    expect(yield* f.legacy).toBe(0);
    const before = parse(dir, "worker.json");
    const lease = yield* acquireLease(dir);
    expect(lease).not.toBeNull();
    try {
      expect(yield* f.run("dry-run")).toBe(0);
      expect(f.calls).toEqual([]);
    } finally {
      yield* releaseLease(lease);
    }
    expect(yield* f.run("dry-run")).toBe(0);
    expect(parse(dir, "worker.json")).toEqual(before);
    const messages = parse(dir, "executor-messages.json");
    expect(yield* f.legacy).toBe(0);
    expect(parse(dir, "executor-messages.json")).toEqual(messages);
    expect(yield* f.run("dry-run")).toBe(0);
    expect(f.metadataReads).toHaveLength(4);
    expect((yield* TestConsole.logLines).join("\n")).toContain('"unchanged":2');
    expect(f.calls.some(({ name }) => name === "modify")).toBe(false);
  })
);

it.effect(
  "rejects ambiguous inventory and an unverified profile, including just before writing",
  () =>
    Effect.gen(function* () {
      const f = fixture(yield* folder);
      f.state.extraLink = true;
      expect(yield* f.run()).toBe(1);
      expect(f.calls).toEqual([]);
      f.state.extraLink = false;
      f.state.profile = "wrong@example.test";
      expect(yield* f.run()).toBe(1);
      expect(f.calls.map(({ name }) => name)).toEqual(["profile"]);
      const second = fixture(yield* folder);
      second.state.writeProfile = "wrong@example.test";
      expect(yield* second.run()).toBe(1);
      expect(second.calls.at(-1)?.name).toBe("profile");
      expect(second.calls.some(({ name }) => name === "modify")).toBe(false);
    })
);

it("requires both shadow signals and a separate explicit active approval", () => {
  expect(messageMode("dry-run", ["--dry-run"], null)).toBe(true);
  expect(messageMode("write", [], "yes")).toBe(true);
  expect(messageMode("dry-run", [], null)).toBe(false);
  expect(messageMode("write", ["--dry-run"], null)).toBe(false);
  expect(messageMode("dry-run", ["--dry-run"], "")).toBe(false);
  expect(messageMode("dry-run", ["--dry-run"], "yes")).toBe(false);
  expect(messageMode("write", [], "")).toBe(false);
  expect(messageMode("write", ["--dry-run"], "yes")).toBe(false);
  expect(messageMode("evaluation", ["--dry-run"], "")).toBe(false);
});

it.effect(
  "opts in at the entrypoint without changing the default transport gates",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder;
      const entry = (config: Record<string, string>) =>
        runTriageEntry(["--dry-run"]).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord(
                {
                  TRIAGE_MODE: "dry-run",
                  TRIAGE_STATE_DIR: dir,
                  ...config,
                },
                { preserveEmptyStrings: true }
              )
            )
          )
        );
      expect(yield* entry({})).toBe(1);
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "scope" });
      expect(
        yield* entry({
          GMAIL_TRANSPORT: "executor-messages",
          TRIAGE_PERSONAL_WRITES: "yes",
        })
      ).toBe(1);
      expect((yield* TestConsole.errorLines).join("\n")).toContain(
        "TRIAGE FAILED"
      );
      expect(yield* entry({ GMAIL_TRANSPORT: "executor-messages" })).toBe(1);
      expect(parse(dir, "health.json")).toMatchObject({ outcome: "scope" });
    })
);
