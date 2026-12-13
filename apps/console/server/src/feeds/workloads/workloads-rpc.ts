import { NodeFileSystem } from "@effect/platform-node";
import { WorkloadsRpcs } from "@homelab/api/workloads";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { WorkloadsState } from "./workloads-state.ts";

type KubernetesBoundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;
const handlers = WorkloadsRpcs.toLayerHandler(
  "WatchWorkloads",
  Effect.gen(function* () {
    const state = yield* WorkloadsState;
    return () => state.changes;
  })
);

export const workloadsRpc = (kubernetes: KubernetesBoundary) =>
  RpcServer.layerHttp({
    group: WorkloadsRpcs,
    path: "/rpc/workloads",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(
      WorkloadsState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
