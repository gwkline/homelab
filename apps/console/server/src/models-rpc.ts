import { ModelsRpcs } from "@homelab/api/models";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { withoutFrameHeaders } from "./action-serialization.ts";
import { ModelFeedbackOperator } from "./model-feedback-operator.ts";
import { ModelInference } from "./model-inference.ts";

const handlers = ModelsRpcs.toLayer(
  Effect.gen(function* () {
    const { classify, generate, list, saveFeedback } = yield* ModelInference;
    const isOperator = yield* ModelFeedbackOperator;
    return {
      ClassifyEmail: classify,
      GenerateVoice: generate,
      ListModels: (_, { headers }) =>
        Effect.all([list, isOperator(headers)], { concurrency: 2 }).pipe(
          Effect.map(([registry, feedbackAllowed]) => ({
            ...registry,
            feedbackAllowed,
          }))
        ),
      SaveEmailFeedback: (feedback, { headers }) =>
        Effect.flatMap(isOperator(headers), (allowed) =>
          allowed
            ? saveFeedback(feedback)
            : Effect.succeed("forbidden" as const)
        ),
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
