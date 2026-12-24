import { fileURLToPath } from "node:url";

import { Data, Effect, FileSystem, Schema } from "effect";

import { kustomize, parseObjects, repoRoot } from "./objects.ts";
import type { KubeObject } from "./objects.ts";

export interface ManifestModule {
  readonly base: `deploy/${string}/base`;
}

const base = <Name extends string>(name: Name) =>
  ({ base: `deploy/${name}/base` }) as const satisfies ManifestModule;

export const coreModules = [
  base("namespaces"),
  base("policies"),
  base("image-policy"),
  base("github-tokens"),
  base("tailscale"),
  base("postgres"),
  base("cloudbeaver"),
  base("t3code"),
  base("t3code-desktop"),
  base("hermes"),
  base("panel-storage"),
  base("retained-secrets"),
  base("console"),
  base("headlamp"),
  base("loki"),
  base("victoriametrics"),
  base("grafana"),
  base("factory"),
  base("deployer"),
  base("work-docker-vm"),
  base("work-t3code"),
  base("work-t3code-desktop"),
  base("email-classifier"),
] as const;

export const knowledgeModule = base("knowledge");
export type AppModule = (typeof coreModules)[number] | typeof knowledgeModule;

export interface RenderedModule {
  readonly module: AppModule;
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

export const renderModule = Effect.fnUntraced(function* renderModule(
  module: AppModule
) {
  const objects = yield* kustomize(module.base);
  return {
    module,
    // Kustomize excludes the node's local-config ConfigMap from its output.
    objects:
      module.base === "deploy/work-docker-vm/base"
        ? yield* dockerEndpoint(objects)
        : objects,
  } satisfies RenderedModule;
});
