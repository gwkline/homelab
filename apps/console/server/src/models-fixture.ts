import type { AuditEntry } from "@homelab/api/actions";
import { Effect, Layer } from "effect";

import { ModelFeedbackOperator } from "./model-feedback-operator.ts";
import { makeModelInference, ModelInference } from "./model-inference.ts";
import { trainingFixture } from "./training-fixture.ts";

const fixtureFetch: typeof fetch = (input) => {
  const url = new URL(String(input));
  switch (url.pathname) {
    case "/readyz": {
      return Promise.resolve(
        Response.json({ inference_device: "cpu", model_version: "fixture-v4" })
      );
    }
    case "/predict": {
      return Promise.resolve(
        Response.json({
          inference_device: "cpu",
          label: "respond",
          latency_ms: 24.2,
          model_version: "fixture-v4",
          probabilities: { archive: 0.08, "mark-read": 0.05, respond: 0.87 },
        })
      );
    }
    case "/health": {
      return Promise.resolve(Response.json({ ok: true }));
    }
    case "/v1/chat/completions": {
      return Promise.resolve(
        Response.json({
          choices: [
            {
              message: {
                content:
                  url.hostname === "classic.example.test"
                    ? "I think I can make it. See you then!"
                    : "Sounds great, I’ll see you there!",
              },
            },
          ],
        })
      );
    }
    default: {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
  }
};

export const modelsFixture = (offline: boolean, audit: AuditEntry[] = []) =>
  Layer.mergeAll(
    trainingFixture(audit),
    Layer.succeed(
      ModelInference,
      makeModelInference(
        {
          classic: {
            base: offline ? "" : "https://classic.example.test",
            device: "Apple GPU",
            version: "v5 archive",
          },
          current: {
            base: "https://current.example.test",
            device: "Apple GPU",
            version: "v3 keeper",
          },
          email: { base: "https://classifier.example.test" },
        },
        offline
          ? (input, init) =>
              new URL(String(input)).hostname === "current.example.test"
                ? Promise.resolve(new Response(null, { status: 503 }))
                : fixtureFetch(input, init)
          : fixtureFetch
      )
    ),
    Layer.succeed(ModelFeedbackOperator, {
      enabled: true,
      isOperator: (headers) =>
        Effect.succeed(
          headers["tailscale-user-login"] === "fixture@example.test"
        ),
      save: (_, entry) =>
        Effect.succeed(
          entry.modelVersion === "fixture-v4" ? "saved" : "invalid"
        ),
    })
  );
