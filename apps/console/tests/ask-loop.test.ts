import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, expect, vi } from "vitest";

import { makeAskModel } from "../server/src/ask/model-request.ts";
import type { AgentTool } from "../server/src/ask/tool.ts";
import { textResult } from "../server/src/ask/tool.ts";

const endpoint = "https://chat.test/v1/chat/completions";
const input = {
  coverage: [],
  evidence: [],
  history: [],
  proposals: [],
  question: "Check the cluster",
};
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const answer = {
  answer: "Done.",
  citations: [],
  proposal: null,
};

const toolCall = (name: string, args: string, id = "call_1") =>
  Response.json({
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            {
              function: { arguments: args, name },
              id,
              type: "function",
            },
          ],
        },
      },
    ],
  });

const echoTool = (
  execute: AgentTool["execute"] = () =>
    Effect.succeed(textResult("pod is ready"))
): AgentTool => ({
  access: "read",
  description: "Echo cluster status",
  execute,
  name: "cluster_status",
  parameters: {
    additionalProperties: false,
    properties: {},
    type: "object",
  },
  timeout: Duration.seconds(5),
});

it.effect("runs a multi-step tool loop and returns the final answer", () =>
  Effect.gen(function* () {
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(toolCall("cluster_status", "{}"))
      .mockResolvedValueOnce(toolCall("cluster_status", "{}", "call_2"))
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const execute = vi.fn(() => Effect.succeed(textResult("ready")));
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(yield* model({ ...input, tools: [echoTool(execute)] })).toEqual({
      reply: answer,
      steps: [
        { name: "cluster_status", ok: true, summary: "ready" },
        { name: "cluster_status", ok: true, summary: "ready" },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(3);
  })
);

it.effect("feeds a tool error back to the model and continues", () =>
  Effect.gen(function* () {
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(toolCall("cluster_status", "{}"))
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(
      yield* model({
        ...input,
        tools: [
          echoTool(() =>
            Effect.succeed(textResult("backend unavailable", false))
          ),
        ],
      })
    ).toEqual({
      reply: answer,
      steps: [
        { name: "cluster_status", ok: false, summary: "backend unavailable" },
      ],
    });
    const second = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(
        Schema.Struct({
          messages: Schema.Array(
            Schema.Struct({
              content: Schema.optional(Schema.String),
              role: Schema.String,
            })
          ),
        })
      )
    )(fetcher.mock.calls[1]?.[1]?.body);
    expect(second.messages.at(-1)).toMatchObject({
      content: "backend unavailable",
      role: "tool",
    });
  })
);

it.effect("stops when the step limit is reached without a final answer", () =>
  Effect.gen(function* () {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(toolCall("cluster_status", "{}"))
      );
    const execute = vi.fn(() => Effect.succeed(textResult("ready")));
    const model = makeAskModel(
      endpoint,
      "fixture-model",
      undefined,
      fetcher,
      "25 seconds",
      { maxSteps: 2 }
    );
    assert(model);
    expect(yield* model({ ...input, tools: [echoTool(execute)] })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
  })
);

it.effect("feeds an unknown tool back to the model", () =>
  Effect.gen(function* () {
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(toolCall("missing_tool", "{}"))
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(yield* model({ ...input, tools: [echoTool()] })).toEqual({
      reply: answer,
      steps: [
        {
          name: "missing_tool",
          ok: false,
          summary: "Unknown tool: missing_tool",
        },
      ],
    });
  })
);

it.effect("times out a hung tool and reports the failure to the model", () =>
  Effect.gen(function* () {
    const content = yield* encode(answer);
    const started = Promise.withResolvers<boolean>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(toolCall("cluster_status", "{}"))
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const model = makeAskModel(
      endpoint,
      "fixture-model",
      undefined,
      fetcher,
      "25 seconds",
      { toolTimeout: "5 seconds" }
    );
    assert(model);
    const request = yield* Effect.forkChild(
      model({
        ...input,
        tools: [
          echoTool(() =>
            Effect.sync(() => {
              started.resolve(true);
            }).pipe(Effect.flatMap(() => Effect.never))
          ),
        ],
      })
    );
    yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(request)).toEqual({
      reply: answer,
      steps: [
        {
          name: "cluster_status",
          ok: false,
          summary: "Tool cluster_status timed out.",
        },
      ],
    });
  })
);
