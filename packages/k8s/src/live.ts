import type { Machine } from "@homelab/domain/machine";
import type { Pod } from "@homelab/domain/pod";
// The live Kubernetes boundary: the HTTP client, the in-cluster endpoint
// with its rotating token, and the two KindSpecs the console folds
// today, served through the generic watch. Every future kind task adds
// its own spec file and registers it — this module never grows again.
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpClient } from "effect/http";

import { decodeNodeJson, machineFromNodeJson } from "./decode.ts";
import { resolveEndpoint } from "./endpoint.ts";
import { decodePod } from "./kinds/pod.ts";
import { Kubernetes } from "./kubernetes.ts";
import { podLogs as readPodLogs } from "./logs.ts";
import { defaultPolicy } from "./reconnect.ts";
import type { ReconnectHooks, ReconnectPolicy } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";
import { watchKind } from "./watch-kind.ts";

// The two registered kinds. Decoding is the API object to the domain
// projection; each kind's file is its decoder and its fixture.
const nodeSpec: KindSpec<Machine> = {
  clusterScoped: true,
  decode: (json) => Effect.map(decodeNodeJson(json), machineFromNodeJson),
  name: "nodes",
  path: "/api/v1/nodes",
};
const podSpec: KindSpec<Pod> = {
  decode: decodePod,
  name: "pods",
  path: "/api/v1/pods",
};
// The registry belongs to the kinds (src/kinds/*.ts, the CL wave): one
// registration per kind name, decoded into its domain schema. These
// two serving specs stay LOCAL and unregistered — the fold they feed
// still consumes Machine/PodSummary, so they keep their own decoders
// until SP-29's fold rebuild switches the console onto the registered
// domain kinds and deletes this file's inline decoders.

export const makeKubernetesLive = (reconnectPolicy: ReconnectPolicy) =>
  Layer.effect(
    Kubernetes,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const endpoint = yield* resolveEndpoint;
      const fs = yield* FileSystem.FileSystem;
      return Kubernetes.of({
        podLogs: (input) =>
          Stream.provideService(
            readPodLogs(client, endpoint, input),
            FileSystem.FileSystem,
            fs
          ),
        watchKind: <A>(spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) =>
          Stream.provideService(
            watchKind(client, endpoint, spec, hooks, reconnectPolicy),
            FileSystem.FileSystem,
            fs
          ),
        watchNodes: (hooks?: ReconnectHooks | undefined) =>
          Stream.provideService(
            watchKind(client, endpoint, nodeSpec, hooks, reconnectPolicy),
            FileSystem.FileSystem,
            fs
          ),
        watchPods: (hooks?: ReconnectHooks | undefined) =>
          Stream.provideService(
            watchKind(client, endpoint, podSpec, hooks, reconnectPolicy),
            FileSystem.FileSystem,
            fs
          ),
      });
    })
  );

export const KubernetesLive = makeKubernetesLive(defaultPolicy);
