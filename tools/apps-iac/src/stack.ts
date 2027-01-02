import * as Kubernetes from "@alchemy.run/kubernetes";
import { ProcessLive } from "@homelab/process/live";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Effect } from "effect";

import { isDeployerTarget } from "./deployer-boundary.ts";
import {
  coreModules,
  extraModules,
  knowledgeModule,
  personalKnowledgeModule,
  renderModule,
} from "./modules.ts";
import { foundations, objectId, pinImages } from "./objects.ts";
import type { ImageDigests, KubeObject } from "./objects.ts";

export interface AppsOptions {
  readonly imageDigests?: ImageDigests;
  readonly includeDeployerTargets?: boolean;
  readonly includeExtras?: boolean;
  readonly onlyKinds?: readonly string[] | null;
}

export const renderApps = Effect.fnUntraced(function* renderApps({
  imageDigests = {},
  includeDeployerTargets = false,
  includeExtras = false,
  onlyKinds = null,
}: AppsOptions = {}) {
  const modules = [
    ...coreModules,
    ...(includeDeployerTargets ? [knowledgeModule] : []),
    ...(includeDeployerTargets && !includeExtras
      ? [personalKnowledgeModule]
      : []),
    ...(includeExtras ? extraModules : []),
  ];
  const rendered = yield* Effect.forEach(modules, (module) =>
    renderModule(module)
  );
  return yield* Effect.forEach(rendered, ({ module, objects }) =>
    Effect.forEach(
      objects.filter(
        (object) =>
          (onlyKinds === null || onlyKinds.includes(object.kind)) &&
          (includeDeployerTargets || !isDeployerTarget(module, object))
      ),
      (object) => pinImages(object, imageDigests)
    )
  );
});

const isServiceAccountTokenSecret = (object: KubeObject) =>
  object.kind === "Secret" &&
  object["type"] === "kubernetes.io/service-account-token";

export const applyBatches = (modules: readonly (readonly KubeObject[])[]) => {
  const batches = modules.map(foundations);
  const namespaces = batches.flatMap(({ first }) => first);
  const serviceAccountTokens = batches.flatMap(({ rest }) =>
    rest.filter(isServiceAccountTokenSecret)
  );
  // The token controller deletes Secrets whose ServiceAccounts do not exist.
  return [
    namespaces,
    ...batches.map(({ rest }) =>
      rest.filter((object) => !isServiceAccountTokenSecret(object))
    ),
    serviceAccountTokens,
  ].filter((batch) => batch.length > 0);
};

type Cluster = Kubernetes.Connection | Output.Output<Kubernetes.Connection>;

export const apps = (cluster: Cluster, options?: AppsOptions) =>
  Effect.gen(function* applyApps() {
    const batches = applyBatches(yield* renderApps(options));
    let connection = Output.asOutput(cluster);
    for (const batch of batches) {
      const upstream = connection;
      const resources = yield* Effect.forEach(batch, (manifest) =>
        Kubernetes.Manifest(objectId(manifest), { cluster: upstream, manifest })
      );
      // Alchemy applies independently unless its inputs reference prior outputs.
      connection = Output.all(
        connection,
        ...resources.map(({ uid }) => uid)
      ).pipe(Output.map(([previous]) => previous as Kubernetes.Connection));
    }
  }).pipe(Effect.orDie, RemovalPolicy.retain(), Effect.provide(ProcessLive));
