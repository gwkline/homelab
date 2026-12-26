import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { assert, expect, vi } from "vitest";

import { makeAskModel } from "../server/src/ask/model-request.ts";

const endpoint = "https://chat.test/v1/chat/completions";
const current = {
  coverage: [],
  evidence: [{ id: "doc-1", label: "Runbook", summary: "Read the runbook." }],
  proposals: [],
  question: "Where are the docs?",
};
const input = { ...current, history: [] };
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(Schema.Struct({ content: Schema.String })),
    })
  )
);
const decodeContext = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

it.effect("runs one Knowledge tool call and answers with its results", () =>
  Effect.gen(function* () {
    const tool = yield* encode({
      tool: "search_knowledge",
      query: " recovery ",
    });
    const answer = {
      answer: "See the runbook.",
      citations: ["doc-1"],
      proposal: null,
    };
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content: tool } }] })
      )
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const searchKnowledge = vi.fn(() =>
      Effect.succeed({
        coverage: ["Knowledge: 1 matching source"],
        evidence: current.evidence,
      })
    );
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(yield* model({ ...input, searchKnowledge })).toEqual(answer);
    expect(searchKnowledge).toHaveBeenCalledExactlyOnceWith("recovery");
    const [first, second] = yield* Effect.forEach(
      fetcher.mock.calls,
      ([, options]) =>
        decodeBody(options?.body).pipe(
          Effect.flatMap(({ messages }) =>
            decodeContext(messages.at(-1)?.content)
          )
        )
    );
    expect(first).toMatchObject({ availableTools: ["search_knowledge"] });
    expect(second).not.toHaveProperty("availableTools");
    expect(second).toMatchObject({
      coverage: ["Knowledge: 1 matching source"],
    });
  })
);

it.effect(
  "does not dispatch unsupported, blank or repeated tool requests",
  () =>
    Effect.gen(function* () {
      const searchKnowledge = vi.fn(() =>
        Effect.succeed({ coverage: [], evidence: [] })
      );
      const tool = yield* encode({
        tool: "search_knowledge",
        query: "recovery",
      });
      const blank = yield* encode({ tool: "search_knowledge", query: " " });
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementation(() =>
          Promise.resolve(
            Response.json({ choices: [{ message: { content: tool } }] })
          )
        )
        .mockResolvedValueOnce(
          Response.json({ choices: [{ message: { content: blank } }] })
        );
      const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
      assert(model);
      expect(yield* model({ ...input, searchKnowledge })).toBeNull();
      expect(yield* model(input)).toBeNull();
      expect(searchKnowledge).not.toHaveBeenCalled();
      expect(yield* model({ ...input, searchKnowledge })).toBeNull();
      expect(searchKnowledge).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(4);
    })
);
