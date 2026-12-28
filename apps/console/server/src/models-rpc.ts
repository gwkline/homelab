import { randomUUID } from "node:crypto";

import type { EmailInput, EmailPrediction } from "@homelab/api/models";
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
import { TrainingSourceLive } from "./training-live.ts";
import { TrainingSource } from "./training-source.ts";

export const modelsLive = Layer.mergeAll(
  ModelInferenceLive,
  ModelFeedbackOperatorLive,
  TrainingSourceLive
);

const handlers = ModelsRpcs.toLayer(
  Effect.gen(function* () {
    const { classify, generate, list } = yield* ModelInference;
    const { enabled, isOperator, save } = yield* ModelFeedbackOperator;
    const training = yield* TrainingSource;
    const predictions = new WeakMap<
      Rpc.ServerClient,
      Pick<typeof EmailPrediction.Type, "label" | "model_version"> & {
        readonly actor: string | undefined;
        readonly email: EmailInput;
        readonly ids: Map<string, string>;
      }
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
      ClassifyEmail: (email, { client, headers }) =>
        classify(email).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result._tag === "available") {
                const { label, model_version } = result.prediction;
                predictions.set(client, {
                  actor: headers["tailscale-user-login"],
                  email,
                  ids: new Map(),
                  label,
                  model_version,
                });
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
          !prediction?.actor ||
          prediction.actor !== headers["tailscale-user-login"] ||
          prediction.label !== feedback.predictedLabel ||
          prediction.label === feedback.correctLabel ||
          prediction.email.from !== feedback.email.from ||
          prediction.email.subject !== feedback.email.subject ||
          prediction.email.snippet !== feedback.email.snippet
        ) {
          return "invalid" as const;
        }
        const id = prediction.ids.get(feedback.correctLabel) ?? randomUUID();
        prediction.ids.set(feedback.correctLabel, id);
        return yield* save(headers, {
          ...feedback,
          id,
          modelVersion: prediction.model_version,
        });
      }, Effect.uninterruptible),
    };
  })
);

export const modelsRpcLayer = <E, R>(
  inference: Layer.Layer<
    ModelInference | ModelFeedbackOperator | TrainingSource,
    E,
    R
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
