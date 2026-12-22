import { it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { assert, expect, vi } from "vitest";

import { makeAskModel } from "../server/src/ask/model.ts";

const input = {
  coverage: ["Metrics: no readings"],
  evidence: [{ id: "doc-1", label: "Runbook", summary: "Read the runbook." }],
  history: [],
  proposals: [],
  question: "Where are the docs?",
};

const endpoint = "https://chat.test/v1/chat/completions";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "sends bounded Console evidence to the configured chat endpoint",
  () =>
    Effect.gen(function* () {
      const reply = {
        answer: "See the runbook.",
        citations: ["doc-1"],
        proposal: null,
      };
      const content = yield* encode(reply);
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          choices: [{ message: { content } }],
        })
      );
      const model = makeAskModel(
        endpoint,
        "fixture-model",
        Redacted.make("test-key"),
        fetcher
      );
      assert(model);
      const result = yield* model(input);
      expect(result).toEqual(reply);
      const [call] = fetcher.mock.calls;
      expect(call?.[0].toString()).toBe(endpoint);
      expect(call?.[1]).toMatchObject({ method: "POST", redirect: "error" });
      expect(new Headers(call?.[1]?.headers).get("authorization")).toBe(
        "Bearer test-key"
      );
      const body = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(call?.[1]?.body);
      const expectedInput = yield* encode(input);
      expect(body).toMatchObject({
        messages: [
          { role: "system" },
          { content: expectedInput, role: "user" },
        ],
        model: "fixture-model",
        stream: false,
      });
    })
);

it.effect("rejects malformed replies and invalid configuration", () =>
  Effect.gen(function* () {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: "not JSON" } }] })
      );
    expect(makeAskModel("file:///tmp/model", "fixture-model")).toBeNull();
    expect(makeAskModel(endpoint, "")).toBeNull();
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    const result = yield* model(input);
    expect(result).toBeNull();
  })
);
