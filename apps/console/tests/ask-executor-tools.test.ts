import { it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { expect, vi } from "vitest";

import {
  connectExecutor,
  parseRpcResult,
} from "../server/src/ask/executor-mcp.ts";
import {
  accessOf,
  adaptExecutorTools,
  parseAllowlist,
} from "../server/src/ask/executor-tools.ts";

it.effect("parses JSON and SSE MCP responses", () =>
  Effect.sync(() => {
    expect(
      parseRpcResult('{"result":{"tools":[]}}', "application/json")
    ).toEqual({ result: { tools: [] } });
    expect(
      parseRpcResult(
        'event: message\ndata: {"result":{"ok":true}}\n\n',
        "text/event-stream"
      )
    ).toEqual({ result: { ok: true } });
  })
);

it.effect("exposes only allowlisted read-only Executor tools by default", () =>
  Effect.gen(function* () {
    const decodeMethod = Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Struct({ method: Schema.String }))
    );
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      const body = decodeMethod(String(init?.body));
      if (body._tag === "None") {
        return Promise.resolve(new Response(null, { status: 400 }));
      }
      if (body.value.method === "initialize") {
        return Promise.resolve(
          new Response("{}", {
            headers: { "mcp-session-id": "sess-1" },
          })
        );
      }
      if (body.value.method === "notifications/initialized") {
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      if (body.value.method === "tools/list") {
        return Promise.resolve(
          Response.json({
            result: {
              tools: [
                {
                  annotations: { readOnlyHint: true },
                  description: "Search mail",
                  inputSchema: { type: "object" },
                  name: "gmail.search",
                },
                {
                  annotations: { readOnlyHint: false },
                  name: "gmail.send",
                },
                { name: "calendar.list" },
              ],
            },
          })
        );
      }
      return Promise.resolve(Response.json({ result: {} }));
    });
    const client = yield* connectExecutor(
      {
        clientId: "console",
        token: Redacted.make("token"),
        url: "https://executor.test/mcp",
      },
      fetcher
    );
    expect(client).not.toBeNull();
    if (client === null) {
      return;
    }
    const listed = yield* client.list();
    const [search, send, calendar] = listed;
    expect(search && accessOf(search)).toBe("read");
    expect(send && accessOf(send)).toBe("mutate");
    expect(calendar && accessOf(calendar)).toBe("mutate");
    const tools = adaptExecutorTools(
      listed,
      client,
      parseAllowlist("gmail.search,gmail.send,calendar.list"),
      { allowMutating: false }
    );
    expect(tools.map(({ name }) => name)).toEqual(["gmail.search"]);
    expect(parseAllowlist("")).toEqual(new Set());
    expect(parseAllowlist("*")).toBe("all");
  })
);
