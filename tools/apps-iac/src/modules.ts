import { Effect } from "effect";

import { kustomize, objectId } from "./objects.ts";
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
  base("cliproxyapi"),
  base("t3code-desktop"),
  base("hermes"),
  base("panel-storage"),
  base("retained-secrets"),
  base("console"),
  base("loki"),
  base("victoriametrics"),
  base("deployer"),
  base("work-docker-vm"),
  base("work-ssd-headroom"),
  base("work-t3code"),
  base("work-t3code-desktop"),
  base("email-classifier"),
] as const;

export const knowledgeModule = base("knowledge");

export const personalKnowledgeModule = base("personal-knowledge");

export const extraModules = [
  base("photos"),
  base("executor"),
  base("email-triage"),
  base("chat-model"),
  base("kured"),
  base("nas-backup"),
  base("personal-knowledge"),
] as const;

export type AppModule<E = never, R = never> =
  | ManifestModule
  | TypedModule<E, R>;

export interface RenderedModule<E = never, R = never> {
  readonly module: AppModule<E, R>;
  readonly objects: readonly KubeObject[];
}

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
  if (module.base === "deploy/work-ssd-headroom/base") {
    const home = yield* kustomize("clusters/home/base");
    const ids = new Set(objects.map(objectId));
    objects = home.filter((object) => ids.has(objectId(object)));
  }
  return {
    module,
    objects,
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
