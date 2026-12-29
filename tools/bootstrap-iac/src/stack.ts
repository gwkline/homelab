import * as Kubernetes from "@alchemy.run/kubernetes";
import {
  POLICY_CHART_VERSION,
  TS_CHART_VERSION,
} from "@homelab/host-ops/src/versions.ts";
import { ProcessLive } from "@homelab/process/live";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Effect } from "effect";

import {
  HardenImagePolicy,
  HelmUpgrade,
  Kubectl,
  WaitForCrds,
} from "./actions.ts";
import {
  digest,
  foundations,
  kustomize,
  manifestFile,
  objectId,
  readText,
  readValues,
  repoRoot,
} from "./objects.ts";
import type { KubeObject } from "./objects.ts";

// Everything the stack applies besides the two charts. None of it may also be a
// deploy/deployer target.
export const sources = {
  files: {
    priorityClasses: "deploy/policies/base/priorityclasses.yaml",
    proxyClasses: "deploy/tailscale/proxyclass.yaml",
    proxyGroup: "deploy/tailscale/proxygroup.yaml",
    tailscaleNamespace: "deploy/tailscale/base/namespace.yaml",
  },
  kustomizations: {
    certManager: "deploy/cert-manager/base",
    cnpg: "deploy/cnpg/base",
    eso: "deploy/eso/base",
    operatorPolicies: "deploy/operator-policies/base",
    pluginBarmanCloud: "deploy/plugin-barman-cloud/base",
  },
} as const;

type Cluster = Kubernetes.Connection | Output.Output<Kubernetes.Connection>;

// A resource depends on whatever its props reference, so threading the
// connection through the previous step's outputs is what orders the steps.
const after = (cluster: Cluster, ...upstream: Output.Output[]) =>
  Output.all(Output.asOutput(cluster), ...upstream).pipe(
    Output.map(([connection]) => connection as Kubernetes.Connection)
  );

const apply = (cluster: Cluster, objects: readonly KubeObject[]) =>
  Effect.forEach(objects, (manifest) =>
    Kubernetes.Manifest(objectId(manifest), { cluster, manifest })
  ).pipe(
    Effect.map((applied) =>
      Output.all(...applied.map((resource) => resource.uid))
    )
  );

const waitFor = (
  id: string,
  cluster: Cluster,
  commands: readonly (readonly string[])[],
  revision: unknown
) => Kubectl(id, { commands, connection: cluster, revision });

const rollout = (namespace: string, deployment: string) => [
  "-n",
  namespace,
  "rollout",
  "status",
  `deploy/${deployment}`,
  "--timeout=300s",
];

// An operator shipped as a kustomize base: namespaces and CRDs, then the rest,
// then its rollout.
const operator = (
  name: string,
  cluster: Cluster,
  objects: readonly KubeObject[],
  namespace: string,
  deployments: readonly string[],
  readinessChecks: readonly (readonly string[])[] = []
) =>
  Effect.gen(function* applyOperator() {
    const { first, rest } = foundations(objects);
    const founded = yield* apply(cluster, first);
    const crds = first
      .filter(({ kind }) => kind === "CustomResourceDefinition")
      .map(({ metadata }) => metadata.name);
    const registered = yield* WaitForCrds(`${name}-crds`, {
      connection: after(cluster, founded),
      crds,
      revision: digest(first),
    });
    const applied = yield* apply(after(cluster, registered.ready), rest);
    return yield* waitFor(
      `${name}-ready`,
      after(cluster, applied),
      [
        ...deployments.map((deployment) => rollout(namespace, deployment)),
        ...readinessChecks,
      ],
      digest([rest, readinessChecks])
    );
  });

// The operator and Helm steps of docs/rebuild-runbook.md, in its order.
export const bootstrap = (cluster: Cluster) =>
  Effect.gen(function* bootstrapOperators() {
    const priorityClasses = yield* apply(
      cluster,
      yield* manifestFile(sources.files.priorityClasses)
    );

    const eso = yield* operator(
      "eso",
      after(cluster, priorityClasses),
      yield* kustomize(sources.kustomizations.eso),
      "external-secrets",
      [
        "external-secrets-webhook",
        "external-secrets-cert-controller",
        "external-secrets",
      ]
    );

    const policySpread = "deploy/image-policy/webhook-spread.yaml";
    const policyRevision = [
      POLICY_CHART_VERSION,
      readValues("deploy/image-policy/values.yaml"),
    ];
    const policyController = yield* HelmUpgrade("policy-controller", {
      chart: "policy-controller",
      connection: after(cluster, eso.ready),
      namespace: "cosign-system",
      repo: "https://sigstore.github.io/helm-charts",
      revision: policyRevision,
      valuesFile: "deploy/image-policy/values.yaml",
      version: POLICY_CHART_VERSION,
    });
    const policyReady = yield* waitFor(
      "policy-controller-ready",
      after(cluster, policyController.ready),
      [
        [
          "-n",
          "cosign-system",
          "patch",
          "deployment/policy-controller-webhook",
          "--type=merge",
          "--patch-file",
          `${repoRoot}${policySpread}`,
        ],
        rollout("cosign-system", "policy-controller-webhook"),
      ],
      [policyRevision, readText(policySpread)]
    );
    const hardened = yield* HardenImagePolicy({
      connection: after(cluster, policyReady.ready),
      revision: policyRevision,
    });

    const cnpg = yield* operator(
      "cnpg",
      after(cluster, hardened.message),
      yield* kustomize(sources.kustomizations.cnpg),
      "cnpg-system",
      ["cnpg-controller-manager"]
    );

    const certManager = yield* operator(
      "cert-manager",
      after(cluster, cnpg.ready),
      yield* kustomize(sources.kustomizations.certManager),
      "cert-manager",
      ["cert-manager", "cert-manager-cainjector", "cert-manager-webhook"],
      [
        [
          "wait",
          "--for=jsonpath={.webhooks[0].clientConfig.caBundle}",
          "validatingwebhookconfiguration/cert-manager-webhook",
          "--timeout=180s",
        ],
        [
          "wait",
          "--for=jsonpath={.webhooks[0].clientConfig.caBundle}",
          "mutatingwebhookconfiguration/cert-manager-webhook",
          "--timeout=180s",
        ],
      ]
    );
    const barmanCloud = yield* operator(
      "plugin-barman-cloud",
      after(cluster, certManager.ready),
      yield* kustomize(sources.kustomizations.pluginBarmanCloud),
      "cnpg-system",
      ["barman-cloud"]
    );

    // The operator stays unready until the core set syncs Secret
    // operator-oauth, so nothing here waits on its rollout.
    const tailscaleNamespace = yield* apply(
      after(cluster, barmanCloud.ready),
      yield* manifestFile(sources.files.tailscaleNamespace)
    );
    const tailscaleValues = readValues("deploy/tailscale/values.yaml");
    const tailscale = yield* Kubernetes.HelmChart("tailscale-operator", {
      chart: "tailscale-operator",
      cluster: after(cluster, tailscaleNamespace),
      namespace: "tailscale",
      releaseName: "tailscale-operator",
      repo: "https://pkgs.tailscale.com/helmcharts",
      values: tailscaleValues,
      version: TS_CHART_VERSION,
    });
    const tailscaleCrds = yield* WaitForCrds("tailscale-crds", {
      connection: after(cluster, tailscale.releaseName, tailscale.objects),
      crds: ["proxyclasses.tailscale.com", "proxygroups.tailscale.com"],
      revision: TS_CHART_VERSION,
    });
    const proxyClasses = yield* apply(
      after(cluster, tailscaleCrds.ready),
      yield* manifestFile(sources.files.proxyClasses)
    );
    const proxyGroup = yield* apply(
      after(cluster, proxyClasses),
      yield* manifestFile(sources.files.proxyGroup)
    );

    yield* apply(
      after(cluster, proxyGroup),
      yield* kustomize(sources.kustomizations.operatorPolicies)
    );
  }).pipe(
    Effect.orDie,
    // Deleting a CRD deletes every object of its kind, databases included.
    RemovalPolicy.retain(),
    Effect.provide(ProcessLive)
  );
