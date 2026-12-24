// @effect-diagnostics asyncFunction:off -- evaluates the sandbox programs
// The Gmail export against a fake Executor: each `execute` call runs the
// real sandbox code over a fake tools.gmail, so the printed lines are what
// the export produces end to end.
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { Command } from "effect/cli";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestConsole } from "effect/testing";

import { command } from "../../../models/email-classifier/fetch/export-gmail.ts";

interface ToolCall {
  readonly accountId: string;
  readonly input: {
    readonly path: { readonly id?: string; readonly userId: string };
    readonly query?: Record<string, unknown>;
  };
}
type Tool = (call: ToolCall) => unknown;

// As Executor renders it: one literal per linked account.
const signatureFor = (accounts: string) =>
  "tools.gmail.api.users.gmailUsersMessagesList(input: {\n" +
  `    accountId: ${accounts},\n    input: {},\n  } & {}): Promise<unknown>`;

const fakeTools = (
  users: Record<string, Tool>,
  signature: string = signatureFor('"acc_1"')
) => {
  const calls: ToolCall[] = [];
  const recorded = Object.fromEntries(
    Object.entries(users).map(([name, tool]) => [
      name,
      (call: ToolCall) => {
        calls.push(call);
        return Promise.resolve().then(() => tool(call));
      },
    ])
  );
  const tools = {
    gmail: { api: { users: recorded } },
    search: {
      describe: () => Promise.resolve({ items: [{ signature }] }),
    },
  };
  return { calls, tools };
};

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (tools: unknown, console: unknown) => Promise<void>;

const decodeRequest = Schema.decodeUnknownSync(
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

// Executor v2's execute answer: one JSON envelope as the text content.
const completed = (logs: readonly string[]) => ({
  execution: { logs, ok: true, toolCalls: [], value: null },
  status: "completed",
  unavailableApps: [],
});

const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const asText = (answer: unknown) =>
  typeof answer === "string" ? answer : toJson(answer);

const run = (
  args: readonly string[],
  tools: unknown,
  respond: (logs: readonly string[]) => unknown = completed
) => {
  const executions: string[] = [];
  const client = HttpClient.make((request) =>
    Effect.promise(async () => {
      const text =
        request.body._tag === "Uint8Array" ? (request.body.text ?? "") : "";
      const code = decodeRequest(text).params?.arguments?.code;
      if (code === undefined) {
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ id: 1, jsonrpc: "2.0", result: {} })
        );
      }
      executions.push(code);
      const logged: string[] = [];
      await new AsyncFunction("tools", "console", code)(tools, {
        log: (line: string) => logged.push(line),
      });
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          id: 1,
          jsonrpc: "2.0",
          result: {
            content: [{ text: asText(respond(logged)), type: "text" }],
          },
        })
      );
    })
  );
  return Effect.gen(function* invoke() {
    yield* Command.runWith(command, { version: "test" })(args);
    const lines = (yield* TestConsole.logLines).map(String);
    return { executions, lines };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, client),
        NodeServices.layer,
        TestConsole.layer,
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            EXECUTOR_TOKEN: "tok-1",
            EXECUTOR_URL: "http://executor.test/mcp",
            HOME: "/nonexistent",
          })
        )
      )
    )
  );
};

const message = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  internalDate: "1700000000000",
  labelIds: ["CATEGORY_UPDATES"],
  payload: {
    headers: [
      { name: "From", value: "f".repeat(100) },
      { name: "Subject", value: "[log] hello" },
    ],
  },
  snippet: "s".repeat(200),
  threadId: `t-${id}`,
  ...extra,
});

const compactJson = (id: string, thread: boolean) =>
  `{"L":["CATEGORY_UPDATES"],"d":1700000000000,"f":"${"f".repeat(90)}",` +
  `"i":"${id}","n":"${"s".repeat(170)}","s":"[log] hello"` +
  `${thread ? `,"t":"t-${id}"` : ""}}`;

it.live("no subcommand lists the archive and prints a stride sample", () =>
  Effect.gen(function* listDefault() {
    const pages: Record<string, unknown> = {
      first: {
        messages: Array.from({ length: 15 }, (_, i) => ({ id: `a${i}` })),
        nextPageToken: "second",
      },
      second: {
        messages: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}` })),
      },
    };
    const { calls, tools } = fakeTools({
      gmailUsersMessagesList: (call) =>
        pages[String(call.input.query?.pageToken ?? "first")],
    });
    const { lines } = yield* run([], tools);
    expect(lines).toEqual(["TOTAL_SEEN 25", "IDS 0 a0,a10,b5"]);
    expect(calls.map((call) => call.accountId)).toEqual(["acc_1", "acc_1"]);
    expect(calls[0]?.input.query).toEqual({
      maxResults: 500,
      q: "in:archive -in:inbox -in:sent after:2025/05/19",
    });
  })
);

it.live("a failed list page keeps the ids already seen", () =>
  Effect.gen(function* listFailure() {
    const { tools } = fakeTools({
      gmailUsersMessagesList: (call) => {
        if (call.input.query?.pageToken) {
          throw new Error("quota");
        }
        return { messages: [{ id: "a" }], nextPageToken: "n" };
      },
    });
    const { lines } = yield* run(["list"], tools);
    expect(lines).toEqual([
      'ARCH_LIST_FAIL p1 "Error: quota"',
      "TOTAL_SEEN 1",
      "IDS 0 a",
    ]);
  })
);

it.live("fetch-archive prints compact rows and retries each id once", () =>
  Effect.gen(function* fetchArchive() {
    const attempts = new Map<string, number>();
    const { calls, tools } = fakeTools({
      gmailUsersMessagesGet: (call) => {
        const id = call.input.path.id ?? "";
        const attempt = (attempts.get(id) ?? 0) + 1;
        attempts.set(id, attempt);
        if (id === "gone" || (id === "flaky" && attempt === 1)) {
          throw new Error("403");
        }
        return message(id);
      },
    });
    const { lines } = yield* run(["fetch-archive", "ok,flaky", "gone"], tools);
    expect(lines).toEqual([
      compactJson("ok", true),
      compactJson("flaky", true),
      "ARCH_GET_ERR gone",
    ]);
    expect(attempts.get("gone")).toBe(2);
    expect(calls[0]?.input.query).toEqual({
      format: "metadata",
      metadataHeaders: ["From", "Subject"],
    });
  })
);

it.live("fetch-archive splits long id lists across executions", () =>
  Effect.gen(function* chunked() {
    const { tools } = fakeTools({
      gmailUsersMessagesGet: (call) => message(call.input.path.id ?? ""),
    });
    const ids = Array.from({ length: 100 }, (_, i) => `m${i}`);
    const { executions, lines } = yield* run(
      ["fetch-archive", ids.join(",")],
      tools
    );
    // one account lookup, then ceil(100 / 48) fetches
    expect(executions).toHaveLength(4);
    expect(lines).toEqual(ids.map((id) => compactJson(id, true)));
  })
);

it.live("fetch-threads prints at most 60 messages per thread", () =>
  Effect.gen(function* fetchThreads() {
    const { tools } = fakeTools({
      gmailUsersThreadsGet: (call) => {
        if (call.input.path.id === "bad") {
          throw new Error("404");
        }
        return {
          messages: Array.from({ length: 61 }, (_, i) => message(`m${i}`)),
        };
      },
    });
    const { lines } = yield* run(["fetch-threads", "th", "bad"], tools);
    const rows = Array.from({ length: 60 }, (_, i) =>
      compactJson(`m${i}`, false)
    );
    expect(lines).toEqual([
      `THREAD {"m":[${rows.join(",")}],"t":"th"}`,
      "THREAD_ERR bad",
    ]);
  })
);

it.live("several linked accounts require GMAIL_ACCOUNT_ID", () =>
  Effect.gen(function* ambiguous() {
    const { calls, tools } = fakeTools({}, signatureFor('"acc_1" | "acc_2"'));
    const error = yield* Effect.flip(run(["list"], tools));
    expect(String(error)).toContain("set GMAIL_ACCOUNT_ID");
    expect(String(error)).toContain("acc_1, acc_2");
    expect(calls).toHaveLength(0);
  })
);

it.live("an execution that did not complete fails the command", () =>
  Effect.gen(function* incomplete() {
    const { tools } = fakeTools({
      gmailUsersMessagesGet: (call) => message(call.input.path.id ?? ""),
    });
    const fetch = ["fetch-archive", "a"];
    const busy = yield* Effect.flip(
      run(fetch, tools, () => ({ requestId: "r1", status: "busy" }))
    );
    expect(String(busy)).toContain("executor: execution busy");
    const failed = yield* Effect.flip(
      run(fetch, tools, () => ({
        execution: {
          error: { kind: "TimeoutExceeded", message: "timed out" },
          ok: false,
          toolCalls: [],
        },
        status: "completed",
        unavailableApps: [],
      }))
    );
    expect(String(failed)).toContain("execution failed: timed out");
  })
);

it.live('plain-text output keeps mail text containing "[log] "', () =>
  Effect.gen(function* plainText() {
    const { tools } = fakeTools({
      gmailUsersMessagesGet: (call) => message(call.input.path.id ?? ""),
    });
    const { lines } = yield* run(["fetch-archive", "a,b"], tools, (logs) =>
      logs.join("\n")
    );
    expect(lines).toEqual([compactJson("a", true), compactJson("b", true)]);
  })
);
