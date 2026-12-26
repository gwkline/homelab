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
import {
  TrainingSource,
  TrainingSourceUnconfigured,
} from "./training-source.ts";

export const modelsLive = Layer.mergeAll(
  ModelInferenceLive,
  ModelFeedbackOperatorLive,
  TrainingSourceUnconfigured
);

const handlers = ModelsRpcs.toLayer(
  Effect.gen(function* () {
    const { classify, generate, list } = yield* ModelInference;
    const { enabled, isOperator, save } = yield* ModelFeedbackOperator;
    const training = yield* TrainingSource;
    const predictions = new WeakMap<
      Rpc.ServerClient,
      Pick<typeof EmailPrediction.Type, "label" | "model_version">
    >();
    return {
      ChangeModelRelease: Effect.fnUntraced(function* (change, { headers }) {
        const actor = headers["tailscale-user-login"];
        if (!actor || !(yield* isOperator(headers))) {
          return "forbidden" as const;
        }
        if (!change.confirmation) {
          return "confirmation-required" as const;
        }
        return yield* training.change(actor, change);
      }, Effect.uninterruptible),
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
      GetTraining: (_, { headers }) =>
        Effect.all(
          { data: training.read, releaseAllowed: isOperator(headers) },
          { concurrency: 2 }
        ),
      ListModels: (_, { headers }) =>
        Effect.all([list, isOperator(headers)], { concurrency: 2 }).pipe(
          Effect.map(([registry, feedbackAllowed]) => ({
            ...registry,
            feedbackAllowed,
            feedbackEnabled: enabled,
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
        return yield* save(headers, {
          ...feedback,
          id: randomUUID(),
          modelVersion: prediction.model_version,
        });
      }, Effect.uninterruptible),
    };
  })
);

export const modelsRpcLayer = <E>(
  inference: Layer.Layer<
    ModelInference | ModelFeedbackOperator | TrainingSource,
    E
  >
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
