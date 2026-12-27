import { it } from "@effect/vitest";
import { AskRpcs } from "@homelab/api/ask";
import { KubernetesFake } from "@homelab/k8s/fake";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Effect, Layer, Schema } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, expect, vi } from "vitest";

import { askHandlers } from "../server/src/ask/ask.ts";
import { makeAskModel } from "../server/src/ask/model-request.ts";
import { AskModel } from "../server/src/ask/model.ts";
import { KnowledgeSearchFixture } from "../server/src/knowledge/knowledge-search-fixture.ts";
import { LogSearchFixture } from "../server/src/logs/log-search-fixture.ts";
import { MachinesState } from "../server/src/machines-state.ts";
import { modelsFixture } from "../server/src/models-fixture.ts";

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

it.effect(
  "keeps original citations when Knowledge refinement finds no hits",
  () => {
    const model = Layer.succeed(AskModel, {
      ask: (request) =>
        Effect.gen(function* () {
          assert(request.searchKnowledge);
          const refined = yield* request.searchKnowledge("fixture-no-matches");
          expect(refined.evidence).toEqual(request.evidence);
          expect(refined.coverage).toContain("Knowledge: 2 matching sources");
          return {
            model: "fixture-model",
            reply: {
              answer: "See the original document.",
              citations: ["doc-1"],
              proposal: null,
            },
            source: "homelab" as const,
          };
        }),
      configured: true,
      discovery: () => Effect.die("Unused in knowledge tool tests"),
      health: () =>
        Effect.succeed({ homelab: "healthy", mac: "unconfigured", ok: true }),
      listModels: () =>
        Effect.succeed({ macConfigured: false, macOnline: false, models: [] }),
    });
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(AskRpcs);
      const result = yield* client.AskHomelab({
        history: [],
        question: "Find docs about the Console",
      });
      expect(result).toMatchObject({
        _tag: "answered",
        coverage: expect.arrayContaining(["Knowledge: 2 matching sources"]),
        evidence: [
          { kind: "knowledge", label: "Knowledge search integration" },
        ],
      });
    }).pipe(
      Effect.provide(
        askHandlers.pipe(
          Layer.provide(
            Layer.mergeAll(
              model,
              KnowledgeSearchFixture("available"),
              LogSearchFixture,
              MachinesState.layer.pipe(
                Layer.provide(Layer.merge(KubernetesFake, VictoriaMetricsFake))
              ),
              modelsFixture(false)
            )
          )
        )
      ),
      Effect.scoped
    );
  }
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
