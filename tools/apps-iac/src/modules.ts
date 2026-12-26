import { fileURLToPath } from "node:url";

import { Data, Effect, FileSystem, Schema } from "effect";

import { kustomize, objectId, parseObjects, repoRoot } from "./objects.ts";
import type { KubeObject } from "./objects.ts";
import { postgresModule } from "./postgres.ts";

export interface ManifestModule {
  readonly base: `deploy/${string}/base`;
}

export interface TypedModule<E = never, R = never> {
  readonly objects: Effect.Effect<readonly KubeObject[], E, R>;
}

const base = <Name extends string>(name: Name) =>
  ({ base: `deploy/${name}/base` }) as const satisfies ManifestModule;

export const coreModules = [
  base("namespaces"),
  base("coredns"),
  base("policies"),
  base("image-policy"),
  base("github-tokens"),
  base("tailscale"),
  postgresModule,
  base("t3code"),
  base("t3code-desktop"),
  base("hermes"),
  base("panel-storage"),
  base("retained-secrets"),
  base("console"),
  base("loki"),
  base("victoriametrics"),
  base("deployer"),
  base("work-docker-vm"),
  base("work-t3code"),
  base("work-t3code-desktop"),
  base("email-classifier"),
] as const;

export const knowledgeModule = base("knowledge");

export const extraModules = [
  base("photos"),
  base("executor"),
  base("email-triage"),
  base("chat-model"),
  base("kured"),
  base("nas-backup"),
] as const;

export type AppModule<E = never, R = never> =
  | ManifestModule
  | TypedModule<E, R>;

export interface RenderedModule<E = never, R = never> {
  readonly module: AppModule<E, R>;
  readonly objects: readonly KubeObject[];
}

const DockerEndpoint = Schema.Struct({
  data: Schema.Record(Schema.String, Schema.String),
});
const NodeSettings = Schema.Struct({
  data: Schema.Struct({ "cni-ip": Schema.NonEmptyString }),
});
const nodeSettingsPath = "clusters/home/node/node.yaml";

class ReplacementError extends Data.TaggedError("ReplacementError")<{
  readonly message: string;
}> {}

const dockerEndpoint = Effect.fnUntraced(function* dockerEndpoint(
  objects: readonly KubeObject[]
) {
  const fs = yield* FileSystem.FileSystem;
  const sources = yield* parseObjects(
    yield* fs.readFileString(fileURLToPath(new URL(nodeSettingsPath, repoRoot)))
  );
  const source = sources.find(
    ({ kind, metadata }) =>
      kind === "ConfigMap" && metadata.name === "homelab-node"
  );
  const { data } = yield* Schema.decodeUnknownEffect(NodeSettings)(source);
  const targets = objects.filter(
    ({ kind, metadata }) =>
      kind === "ConfigMap" && metadata.name === "work-docker-endpoint"
  );
  const [target] = targets;
  if (targets.length !== 1 || !target) {
    return yield* new ReplacementError({
      message: "Expected one work-docker-endpoint ConfigMap",
    });
  }
  const endpoint = yield* Schema.decodeUnknownEffect(DockerEndpoint)(target);
  return objects.map((object) =>
    object === target
      ? { ...target, data: { ...endpoint.data, host: data["cni-ip"] } }
      : object
  );
});

const renderManifestModule = Effect.fnUntraced(function* renderManifestModule(
  module: ManifestModule
) {
  let objects = yield* kustomize(module.base);
  if (module.base === "deploy/console/base") {
    // Use the policies with the same cross-base replacements as kubectl.
    const home = yield* kustomize("clusters/home/base");
    const policies = new Map(
      home
        .filter(({ kind }) => kind === "NetworkPolicy")
        .map((policy) => [objectId(policy), policy])
    );
    objects = objects.map((object) => policies.get(objectId(object)) ?? object);
  }
  return {
    module,
    // Kustomize excludes the node's local-config ConfigMap from its output.
    objects:
      module.base === "deploy/work-docker-vm/base"
        ? yield* dockerEndpoint(objects)
        : objects,
  } satisfies RenderedModule;
});

export function renderModule<E, R>(
  module: TypedModule<E, R>
): Effect.Effect<RenderedModule<E, R>, E, R>;
export function renderModule<E, R>(
  module: AppModule<E, R>
): Effect.Effect<
  RenderedModule<E, R>,
  E | Effect.Error<ReturnType<typeof renderManifestModule>>,
  R | Effect.Services<ReturnType<typeof renderManifestModule>>
>;
export function renderModule(
  module: ManifestModule
): ReturnType<typeof renderManifestModule>;
export function renderModule<E, R>(module: AppModule<E, R>) {
  return "objects" in module
    ? Effect.map(module.objects, (objects) => ({ module, objects }))
    : renderManifestModule(module);
}
