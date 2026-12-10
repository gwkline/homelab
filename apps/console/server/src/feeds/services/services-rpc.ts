import { NodeFileSystem } from "@effect/platform-node";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient, HttpRouter } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

// The services RPC surface: whole-state envelopes from the shared fold,
// against the contract both sides import from @homelab/api. The layer
// builder takes the Kubernetes boundary the server was given and closes
// every dependency it needs, so the server assembly registers one layer
// and learns no extra wiring.
import { ServicesRpcs } from "../../../../../../packages/api/src/services.ts";
import { ServicesState } from "./services-state.ts";

type KubernetesBoundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;

const ServicesRpcHandlers = ServicesRpcs.toLayerHandler(
  "WatchServices",
  Effect.gen(function* () {
    const state = yield* ServicesState;
    return () => state.servicesChanges;
  })
);

export const servicesRpc = (
  kubernetes: KubernetesBoundary
): Layer.Layer<
  never,
  Config.ConfigError | KubernetesError,
  HttpRouter.HttpRouter
> =>
  RpcServer.layerHttp({
    group: ServicesRpcs,
    path: "/rpc/services",
    protocol: "websocket",
  }).pipe(
    Layer.provide(ServicesRpcHandlers),
    Layer.provide(
      ServicesState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
