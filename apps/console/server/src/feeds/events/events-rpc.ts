import { NodeFileSystem } from "@effect/platform-node";
import { EventsRpcs } from "@homelab/api/events";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Effect, Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient, HttpRouter } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { EventsState } from "./events-state.ts";

type KubernetesBoundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;
const handlers = EventsRpcs.toLayerHandler(
  "WatchEvents",
  Effect.gen(function* () {
    const state = yield* EventsState;
    return () => state.eventsChanges;
  })
);
export const eventsRpc = (
  kubernetes: KubernetesBoundary
): Layer.Layer<
  never,
  Config.ConfigError | KubernetesError,
  HttpRouter.HttpRouter
> =>
  RpcServer.layerHttp({
    group: EventsRpcs,
    path: "/rpc/events",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(
      EventsState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
