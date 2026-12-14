import { NodeFileSystem } from "@effect/platform-node";
import { JobsRpcs } from "@homelab/api/jobs";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { JobsState } from "./jobs-state.ts";

type Boundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;
const handlers = JobsRpcs.toLayerHandler(
  "WatchJobs",
  Effect.gen(function* () {
    const state = yield* JobsState;
    return () => state.changes;
  })
);
export const jobsRpc = (kubernetes: Boundary) =>
  RpcServer.layerHttp({
    group: JobsRpcs,
    path: "/rpc/jobs",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(
      JobsState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
