import { NodeFileSystem } from "@effect/platform-node";
import { ExternalSecretsRpcs } from "@homelab/api/external-secrets";
import type {
  CredentialSync,
  ExternalSecretsWatch,
} from "@homelab/api/external-secrets";
import type { WatchStatus } from "@homelab/api/live";
import { isPermanent, statusAfter } from "@homelab/k8s/errors";
import type { KubernetesError, ResourceEvent } from "@homelab/k8s/errors";
import {
  clusterSecretStoreSpec,
  externalSecretSpec,
} from "@homelab/k8s/kinds/external-secrets";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { KindSpec } from "@homelab/k8s/registry";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  PubSub,
  Schedule,
  Stream,
  SynchronizedRef,
} from "effect";
import type { Config, FileSystem } from "effect";
import { FetchHttpClient } from "effect/http";
import type { HttpClient, HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { applySecretEvent } from "./external-secret-rows.ts";

const initial = {
  lastUpdatedAt: null,
  rows: [],
  status: "reconnecting",
} as const;

const rbacBackoff = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30)))
  )
);

export class ExternalSecretsState extends Context.Service<
  ExternalSecretsState,
  { readonly changes: Stream.Stream<ExternalSecretsWatch> }
>()("homelab/ExternalSecretsState") {
  static readonly layer = Layer.effect(
    ExternalSecretsState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const state = yield* SynchronizedRef.make<ExternalSecretsWatch>({
        secrets: initial,
        stores: initial,
      });
      const bus = yield* PubSub.sliding<ExternalSecretsWatch>({
        capacity: 1,
        replay: 1,
      });
      yield* PubSub.publish(bus, yield* SynchronizedRef.get(state));
      const watch = <K extends keyof ExternalSecretsWatch>(
        source: K,
        spec: KindSpec<ExternalSecretsWatch[K]["rows"][number]>,
        apply: (
          rows: ExternalSecretsWatch[K]["rows"],
          event: ResourceEvent<ExternalSecretsWatch[K]["rows"][number]>
        ) => ExternalSecretsWatch[K]["rows"]
      ) => {
        const update = (
          f: (
            current: ExternalSecretsWatch[K]
          ) => Effect.Effect<ExternalSecretsWatch[K]>
        ) =>
          SynchronizedRef.updateEffect(state, (current) =>
            Effect.gen(function* () {
              const next = { ...current, [source]: yield* f(current[source]) };
              yield* PubSub.publish(bus, next);
              return next;
            })
          );
        const status = (value: WatchStatus) =>
          update((current) => Effect.succeed({ ...current, status: value }));
        return Stream.suspend(() =>
          kubernetes.watchKind(spec, {
            onStatus: (s) =>
              s._tag === "live"
                ? Effect.void
                : status(
                    s._tag === "permanent"
                      ? "permission-denied"
                      : "reconnecting"
                  ),
          })
        ).pipe(
          Stream.runForEach((event) =>
            update((current) =>
              Effect.map(DateTime.now, (now) => ({
                ...current,
                lastUpdatedAt: DateTime.formatIso(now),
                rows: apply(current.rows, event),
                status: statusAfter(event, current.status),
              }))
            )
          ),
          Effect.retry({
            schedule: rbacBackoff,
            while: (error) => error.status === 403,
          }),
          Effect.catchTag("KubernetesError", (error) =>
            status(isPermanent(error) ? "permission-denied" : "reconnecting")
          ),
          Effect.forkScoped
        );
      };
      yield* watch("secrets", externalSecretSpec, applySecretEvent);
      // Polled, so every event is a whole snapshot.
      yield* watch("stores", clusterSecretStoreSpec, (rows, event) =>
        event.type === "SYNC" ? event.values : rows
      );
      return ExternalSecretsState.of({ changes: Stream.fromPubSub(bus) });
    })
  );
}

export const credentialSyncOf = ({
  secrets: { lastUpdatedAt, rows, status },
}: ExternalSecretsWatch): CredentialSync => {
  const failing = rows.filter((row) => row.condition === "failed");
  return {
    failing: failing.length,
    lastSuccessAt:
      failing
        .flatMap((row) => (row.lastSync ? [row.lastSync] : []))
        .toSorted()
        .at(-1) ?? null,
    lastUpdatedAt,
    observed: rows.length,
    reasons: [...Map.groupBy(failing, (row) => row.reason)].map(
      ([reason, group]) => ({ count: group.length, reason })
    ),
    status,
    unknown: rows.filter((row) => row.condition === "unknown").length,
  };
};

const handlers = ExternalSecretsRpcs.toLayer(
  Effect.map(ExternalSecretsState, (state) => ({
    WatchCredentialSync: () => state.changes.pipe(Stream.map(credentialSyncOf)),
    WatchExternalSecrets: () => state.changes,
  }))
);

type Boundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;

export const externalSecretsRpc = (
  kubernetes: Boundary
): Layer.Layer<
  never,
  Config.ConfigError | KubernetesError,
  HttpRouter.HttpRouter
> =>
  RpcServer.layerHttp({
    group: ExternalSecretsRpcs,
    path: "/rpc/external-secrets",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(
      ExternalSecretsState.layer.pipe(
        Layer.provide(kubernetes),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    Layer.provide(RpcSerialization.layerNdjson)
  );
