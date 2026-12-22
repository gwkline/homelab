import { ModelsRpcs } from "@homelab/api/models";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { ModelInference } from "./model-inference.ts";

const handlers = ModelsRpcs.toLayer(
  Effect.map(ModelInference, ({ classify, generate, list, saveFeedback }) => ({
    ClassifyEmail: classify,
    GenerateVoice: generate,
    ListModels: () => list,
    SaveEmailFeedback: saveFeedback,
  }))
);

export const modelsRpcLayer = <E>(inference: Layer.Layer<ModelInference, E>) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: ModelsRpcs,
    path: "/rpc/models",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(inference),
    Layer.provide(RpcSerialization.layerNdjson)
  );
