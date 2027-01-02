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
import { searchKnowledgeTool } from "../server/src/ask/search-knowledge-tool.ts";
import type { KnowledgeState } from "../server/src/ask/search-knowledge-tool.ts";
import { KnowledgeSearchFixture } from "../server/src/knowledge/knowledge-search-fixture.ts";
import { LogSearchFixture } from "../server/src/logs/log-search-fixture.ts";
import { MachinesState } from "../server/src/machines-state.ts";
import { modelsFixture } from "../server/src/models-fixture.ts";

const endpoint = "https://chat.test/v1/chat/completions";
const current = {
  coverage: ["Knowledge: 2 matching sources"],
  evidence: [{ id: "doc-1", label: "Runbook", summary: "Read the runbook." }],
  proposals: [],
  question: "Where are the docs?",
};
const input = { ...current, history: [] };
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(
        Schema.Struct({
          content: Schema.optional(Schema.String),
          role: Schema.String,
        })
      ),
      tools: Schema.optional(Schema.Unknown),
    })
  )
);

it.effect(
  "keeps original citations when Knowledge refinement finds no hits",
  () => {
    const model = Layer.succeed(AskModel, {
      ask: (request) =>
        Effect.gen(function* () {
          const search = request.tools?.find(
            ({ name }) => name === "search_knowledge"
          );
          assert(search);
          const refined = yield* search.execute({
            query: "fixture-no-matches",
          });
          expect(refined.ok).toBe(true);
          expect(refined.content).toContain("doc-1");
          expect(refined.content).toContain("Knowledge: 2 matching sources");
          return {
            model: "fixture-model",
            reply: {
              answer: "See the original document.",
              citations: ["doc-1"],
              proposal: null,
            },
            source: "homelab" as const,
            steps: [],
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
    const answer = {
      answer: "See the runbook.",
      citations: ["doc-1"],
      proposal: null,
    };
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    function: {
                      arguments: '{"query":" recovery "}',
                      name: "search_knowledge",
                    },
                    id: "call_1",
                    type: "function",
                  },
                ],
              },
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] })
      );
    const search = vi.fn(() =>
      Effect.succeed({
        _tag: "available" as const,
        response: {
          hits: [
            {
              anchors: [],
              fusedRank: 1,
              fusedScore: 1,
              namespace: "test",
              sourceHref: "/knowledge",
              sourceId: "runbook",
              sourceKind: "note" as const,
              sourcePath: "runbook.md",
              text: "Read the runbook.",
              title: "Runbook",
              versionCommit: null,
              versionStatus: "current" as const,
            },
          ],
          mode: "hybrid" as const,
          namespace: "test",
          totalCandidates: 1,
        },
      })
    );
    const state: KnowledgeState = {
      coverage: [...current.coverage],
      evidence: [
        {
          href: "/knowledge",
          id: "doc-1",
          kind: "knowledge",
          label: "Runbook",
          summary: "Read the runbook.",
        },
      ],
    };
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(
      yield* model({
        ...input,
        tools: [searchKnowledgeTool(search, state)],
      })
    ).toEqual({
      reply: answer,
      steps: [
        {
          name: "search_knowledge",
          ok: true,
          summary: expect.stringContaining("Knowledge:"),
        },
      ],
    });
    expect(search).toHaveBeenCalledExactlyOnceWith({
      mode: "hybrid",
      query: "recovery",
      topK: 5,
    });
    const [first, second] = yield* Effect.forEach(
      fetcher.mock.calls,
      ([, options]) => decodeBody(options?.body)
    );
    expect(first?.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          function: expect.objectContaining({ name: "search_knowledge" }),
          type: "function",
        }),
      ])
    );
    expect(second?.messages.at(-1)).toMatchObject({
      role: "tool",
    });
    expect(state.coverage).toContain("Knowledge: 1 matching source");
  })
);

it.effect("does not offer search_knowledge when the tool is omitted", () =>
  Effect.gen(function* () {
    const answer = {
      answer: "Hello.",
      citations: [],
      proposal: null,
    };
    const content = yield* encode(answer);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content } }] })
      );
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    expect(yield* model(input)).toEqual({ reply: answer, steps: [] });
    const body = yield* decodeBody(fetcher.mock.calls[0]?.[1]?.body);
    expect(body.tools).toBeUndefined();
  })
);
