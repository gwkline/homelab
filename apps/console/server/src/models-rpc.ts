import { randomUUID } from "node:crypto";

import type { EmailPrediction } from "@homelab/api/models";
import { ModelsRpcs } from "@homelab/api/models";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { Rpc } from "effect/rpc";

import { withoutFrameHeaders } from "./action-serialization.ts";
import {
  ModelFeedbackOperator,
  ModelFeedbackOperatorLive,
} from "./model-feedback-operator.ts";
import { ModelInference, ModelInferenceLive } from "./model-inference.ts";

export const modelsLive = Layer.merge(
  ModelInferenceLive,
  ModelFeedbackOperatorLive
);

const handlers = ModelsRpcs.toLayer(
  Effect.gen(function* () {
    const { classify, generate, list, saveFeedback } = yield* ModelInference;
    const { audit, isOperator } = yield* ModelFeedbackOperator;
    const predictions = new WeakMap<
      Rpc.ServerClient,
      Pick<typeof EmailPrediction.Type, "label" | "model_version">
    >();
    return {
      ClassifyEmail: (email, { client }) =>
        classify(email).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result._tag === "available") {
                const { label, model_version } = result.prediction;
                predictions.set(client, { label, model_version });
              } else {
                predictions.delete(client);
              }
            })
          )
        ),
      GenerateVoice: generate,
      ListModels: (_, { headers }) =>
        Effect.all([list, isOperator(headers)], { concurrency: 2 }).pipe(
          Effect.map(([registry, feedbackAllowed]) => ({
            ...registry,
            feedbackAllowed,
          }))
        ),
      SaveEmailFeedback: Effect.fnUntraced(function* (
        feedback,
        { client, headers }
      ) {
        if (!(yield* isOperator(headers))) {
          return "forbidden" as const;
        }
        const prediction = predictions.get(client);
        if (
          prediction?.label !== feedback.predictedLabel ||
          prediction.label === feedback.correctLabel
        ) {
          return "invalid" as const;
        }
        const record = {
          correctLabel: feedback.correctLabel,
          id: randomUUID(),
          modelVersion: prediction.model_version,
        };
        if (!(yield* audit(headers, { ...record, phase: "requested" }))) {
          return "audit-unavailable" as const;
        }
        const status = yield* saveFeedback(feedback);
        const recorded = yield* audit(headers, {
          ...record,
          phase: status === "saved" ? "succeeded" : "failed",
        });
        return status === "saved" && !recorded
          ? ("saved-unaudited" as const)
          : status;
      }, Effect.uninterruptible),
    };
  })
);

export const modelsRpcLayer = <E>(
  inference: Layer.Layer<ModelInference | ModelFeedbackOperator, E>
) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: ModelsRpcs,
    path: "/rpc/models",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(inference),
    Layer.provide(
      Layer.succeed(
        RpcSerialization.RpcSerialization,
        withoutFrameHeaders(RpcSerialization.ndjson)
      )
    )
  );
