import { it } from "@effect/vitest";
import { AskRpcs } from "@homelab/api/ask";
import type { AskInput } from "@homelab/api/ask";
import { Effect } from "effect";
import { RpcTest } from "effect/rpc";
import { expect } from "vitest";

import {
  casualTurns,
  setupAskHandlers as setup,
} from "./ask-handler-fixture.ts";

it.effect("answers casual follow-ups without fetching homelab evidence", () => {
  const { ask, handlers, knowledge, logs, machines, pods, source } = setup();
  return Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(AskRpcs);
    const history: AskInput["history"][number][] = [];
    for (const [question, answer] of casualTurns) {
      const reply = yield* client.AskHomelab({
        history: [...history],
        question,
      });
      expect(reply).toMatchObject({
        _tag: "answered",
        answer,
        coverage: [],
        evidence: [],
        proposal: null,
      });
      expect(ask).toHaveBeenLastCalledWith(
        {
          coverage: [],
          evidence: [],
          history,
          proposals: [],
          question,
          tools: [],
        },
        { model: undefined }
      );
      history.push(
        { role: "user", text: question },
        { role: "assistant", text: answer }
      );
    }
    expect(knowledge).not.toHaveBeenCalled();
    expect(logs).not.toHaveBeenCalled();
    expect(machines).not.toHaveBeenCalled();
    expect(pods).not.toHaveBeenCalled();

    for (const question of [
      "Where is the runbook?",
      "Hey, which pods are failing?",
      "Nah, I mean the logs",
    ]) {
      const reply = yield* client.AskHomelab({ history, question });
      expect(reply).toMatchObject({
        _tag: "answered",
        answer: source.summary,
        evidence: [source],
        proposal: null,
      });
      expect(knowledge).toHaveBeenLastCalledWith({
        mode: "hybrid",
        query: question,
        topK: 5,
      });
    }
    expect(machines).toHaveBeenCalledTimes(3);
    expect(pods).toHaveBeenCalledTimes(3);
    expect(logs).toHaveBeenCalledExactlyOnceWith({
      namespace: "",
      query: "",
      service: "",
    });
  }).pipe(Effect.provide(handlers), Effect.scoped);
});

it.effect("grounds acknowledgments that follow a homelab question", () => {
  const { ask, handlers, knowledge, machines, pods, source } = setup();
  return Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(AskRpcs);
    const question = "Yes";
    const history = [
      { role: "user", text: "Which pods are unhealthy?" },
      {
        role: "assistant",
        text: "Would you like me to check live pod health?",
      },
    ] as const;
    const grounded = yield* client.AskHomelab({ history, question });
    expect(grounded).toMatchObject({ _tag: "answered", evidence: [source] });
    expect(ask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        evidence: expect.arrayContaining([
          expect.objectContaining({ id: "pods" }),
        ]),
        history,
        question,
      }),
      { model: undefined }
    );
    expect(knowledge).toHaveBeenCalledExactlyOnceWith({
      mode: "hybrid",
      query: question,
      topK: 5,
    });
    expect(machines).toHaveBeenCalledTimes(1);
    expect(pods).toHaveBeenCalledTimes(1);

    const casual = yield* client.AskHomelab({
      history: [...history, { role: "user", text: "Hello" }],
      question,
    });
    expect(casual).toMatchObject({
      _tag: "answered",
      coverage: [],
      evidence: [],
    });
    expect(knowledge).toHaveBeenCalledTimes(1);
    expect(machines).toHaveBeenCalledTimes(1);
    expect(pods).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(handlers), Effect.scoped);
});

it.effect(
  "searches runbooks from Chat and reports denied refinement without citing old hits",
  () => {
    const { ask, handlers, knowledge, source } = setup();
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(AskRpcs);
      const question = "Search runbooks for backup recovery";
      const found = yield* client.AskHomelab({ history: [], question });
      expect(knowledge).toHaveBeenLastCalledWith({
        mode: "hybrid",
        query: "backup recovery",
        topK: 5,
      });
      expect(found).toMatchObject({
        _tag: "answered",
        coverage: expect.arrayContaining(["Knowledge: 1 matching source"]),
        evidence: [source],
      });

      ask.mockImplementationOnce((input) =>
        Effect.gen(function* () {
          knowledge.mockReturnValueOnce(Effect.succeed({ _tag: "denied" }));
          const search = input.tools?.find(
            ({ name }) => name === "search_knowledge"
          );
          const result = yield* (
            search?.execute({ query: "restore from backup" }) ??
            Effect.succeed(null)
          );
          expect(result?.ok).toBe(true);
          expect(result?.content).toContain("Knowledge: access denied");
          expect(result?.content).not.toContain("doc-1");
          return {
            model: "test-model",
            reply: {
              answer: "Knowledge access was denied.",
              citations: ["doc-1"],
              proposal: null,
            },
            source: "homelab" as const,
            steps: [],
          };
        })
      );
      const denied = yield* client.AskHomelab({ history: [], question });
      expect(denied).toMatchObject({
        _tag: "answered",
        coverage: expect.arrayContaining(["Knowledge: access denied"]),
        evidence: [],
      });
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);

it.effect(
  "returns unavailable for a blank turn or a failed casual reply",
  () => {
    const { ask, handlers, knowledge, logs, machines, pods } = setup();
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(AskRpcs);
      expect(yield* client.AskHomelab({ history: [], question: " " })).toEqual({
        _tag: "unavailable",
      });
      expect(ask).not.toHaveBeenCalled();
      expect(yield* client.AskHomelab({ history: [], question: "yo" })).toEqual(
        {
          _tag: "unavailable",
        }
      );
      expect(ask).toHaveBeenCalledTimes(1);
      expect(knowledge).not.toHaveBeenCalled();
      expect(logs).not.toHaveBeenCalled();
      expect(machines).not.toHaveBeenCalled();
      expect(pods).not.toHaveBeenCalled();
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);
