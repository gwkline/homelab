import { NodeFileSystem } from "@effect/platform-node";
import { NamespacesRpcs } from "@homelab/api/namespaces";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient, HttpRouter } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { NamespacesState } from "./namespaces-state.ts";

const Handlers = NamespacesRpcs.toLayerHandler(
  "WatchNamespaces",
  Effect.gen(function* () {
    const state = yield* NamespacesState;
    return () => state.changes;
  })
);
type Boundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;
export const namespacesRpc = (
  kubernetes: Boundary
): Layer.Layer<
  never,
  Config.ConfigError | KubernetesError,
  HttpRouter.HttpRouter
> =>
  RpcServer.layerHttp({
    group: NamespacesRpcs,
    path: "/rpc/namespaces",
    protocol: "websocket",
  }).pipe(
    Layer.provide(Handlers),
    Layer.provide(
      NamespacesState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
