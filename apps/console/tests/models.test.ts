import { it } from "@effect/vitest";
import { AskInput } from "@homelab/api/ask";
import { Effect, Schema } from "effect";
import { expect, vi } from "vitest";

import { makeModelInference } from "../server/src/model-inference.ts";

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const config = {
  classic: { base: "https://classic.example.test" },
  current: { base: "https://current.example.test" },
  email: { base: "http://classifier.example.test" },
  feedbackPath: "/private/feedback.jsonl",
};

it("validates the full voice prompt as both a question and a history turn", () => {
  const isAsk = Schema.is(AskInput);
  const question = "x".repeat(4000);
  expect(isAsk({ history: [{ role: "user", text: question }], question })).toBe(
    true
  );
  expect(isAsk({ history: [], question: `${question}x` })).toBe(false);
});

it.effect(
  "routes voice chat to the selected register with ordered conversation history",
  () =>
    Effect.gen(function* () {
      const send = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          Response.json({
            choices: [{ message: { content: "  A reply.  " } }],
          })
        )
      );
      const models = makeModelInference(config, send);
      expect(models.voiceOptions.map(({ id }) => id)).toEqual([
        "gavin-voice",
        "gavin-voice-classic",
      ]);
      expect(
        yield* models.chat({
          history: [
            { role: "user", text: "First question" },
            { role: "assistant", text: "First reply" },
            { role: "user", text: "It's 2017. Dated question" },
          ],
          model: "gavin-voice-classic",
          question: "Follow-up",
        })
      ).toEqual({ _tag: "available", text: "A reply." });
      expect(send).toHaveBeenCalledExactlyOnceWith(
        new URL("/v1/chat/completions", config.classic.base),
        expect.objectContaining({
          body: json({
            max_tokens: 500,
            messages: [
              { content: "It's 2014. First question", role: "user" },
              { content: "First reply", role: "assistant" },
              { content: "It's 2017. Dated question", role: "user" },
              { content: "It's 2014. Follow-up", role: "user" },
            ],
            stream: false,
          }),
        })
      );
      expect(
        yield* models.chat({ history: [], model: "other", question: "Hi" })
      ).toEqual({ _tag: "unconfigured" });
      expect(send).toHaveBeenCalledTimes(1);
    })
);

it.effect(
  "classifies against the configured service without persisting email text",
  () =>
    Effect.gen(function* () {
      const send = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          Response.json({
            inference_device: "cuda:0",
            label: "respond",
            latency_ms: 4.2,
            model_version: "v4",
            probabilities: { archive: 0.1, "mark-read": 0.1, respond: 0.8 },
          })
        )
      );
      const append = vi.fn(() => Promise.resolve());
      const models = makeModelInference(config, send, append);
      const email = {
        from: "sender@example.test",
        snippet: "Private content",
        subject: "Test",
      };
      expect(yield* models.classify(email)).toMatchObject({
        _tag: "available",
        prediction: { inference_device: "cuda:0", latency_ms: 4.2 },
      });
      expect(send).toHaveBeenCalledWith(
        new URL("/predict", config.email.base),
        expect.objectContaining({
          body: json(email),
          method: "POST",
          redirect: "error",
        })
      );
      expect(append).not.toHaveBeenCalled();
      expect(
        yield* models.saveFeedback({
          correctLabel: "respond",
          email,
          predictedLabel: "respond",
        })
      ).toBe("invalid");
      expect(append).not.toHaveBeenCalled();
      expect(
        yield* models.saveFeedback({
          correctLabel: "archive",
          email,
          predictedLabel: "respond",
        })
      ).toBe("saved");
      expect(append).toHaveBeenCalledWith(
        config.feedbackPath,
        `${json({ ...email, label: "archive", predicted_label: "respond" })}\n`,
        { encoding: "utf-8", mode: 0o600 }
      );
    })
);

it.effect(
  "compares both voice registers and sends a year only with classic, omitting the MLX model override",
  () =>
    Effect.gen(function* () {
      const send = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          Response.json({
            choices: [{ message: { content: "A draft reply." } }],
          })
        )
      );
      const models = makeModelInference(config, send);
      expect(
        yield* models.generate({
          mode: "compare",
          prompt: "Reply to this text.",
          year: 2017,
        })
      ).toEqual([
        {
          register: "current",
          result: { _tag: "available", text: "A draft reply." },
        },
        {
          register: "classic",
          result: { _tag: "available", text: "A draft reply." },
        },
      ]);
      const sent = new Map(
        send.mock.calls.map(([url, init]) => [String(url), init?.body])
      );
      expect(sent.get("https://current.example.test/v1/chat/completions")).toBe(
        json({
          max_tokens: 500,
          messages: [{ content: "Reply to this text.", role: "user" }],
          stream: false,
        })
      );
      expect(sent.get("https://classic.example.test/v1/chat/completions")).toBe(
        json({
          max_tokens: 500,
          messages: [
            { content: "It's 2017. Reply to this text.", role: "user" },
          ],
          stream: false,
        })
      );
    })
);

it.effect(
  "distinguishes an unconfigured register from unreachable service without surfacing upstream errors",
  () =>
    Effect.gen(function* () {
      const models = makeModelInference(
        { ...config, classic: { base: "" }, feedbackPath: "" },
        () =>
          Promise.resolve(
            new Response("private upstream output", { status: 503 })
          )
      );
      expect(yield* models.list).toMatchObject({
        cards: [
          { health: "unreachable", id: "email-classifier" },
          { health: "unreachable", id: "gavin-voice" },
        ],
        feedbackEnabled: false,
      });
      expect(
        yield* models.generate({
          mode: "compare",
          prompt: "Private",
          year: 2017,
        })
      ).toEqual([
        { register: "current", result: { _tag: "unreachable" } },
        { register: "classic", result: { _tag: "unconfigured" } },
      ]);
    })
);
