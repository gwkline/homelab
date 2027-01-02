// Offline contract for Console fast-eviction and shared Tailscale ingress.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Predicate } from "effect";
import { assert } from "vitest";
import YAML from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

interface K8sObject {
  readonly kind?: string;
  readonly metadata?: {
    readonly annotations?: Record<string, unknown>;
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly spec?: Record<string, unknown>;
}

const isK8sObject = (value: unknown): value is K8sObject =>
  Predicate.isObject(value);

const asObject = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : {};

const parseYamlDocs = (source: string): K8sObject[] =>
  YAML.parseAllDocuments(source)
    .map((doc) => doc.toJS() as unknown)
    .filter(isK8sObject);

const renderKustomize = Effect.fn("renderKustomize")(function* renderKustomize(
  dir: string
) {
  const proc = yield* Process;
  const result = yield* proc
    .run({
      args: ["kustomize", dir],
      command: "kubectl",
      cwd: REPO_ROOT,
      env: { KUBECONFIG: "/dev/null" },
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.flatMap(expectSuccess));
  const docs: readonly K8sObject[] = parseYamlDocs(result.stdout);
  return docs;
});

const renderHome = Effect.runSync(
  Effect.cached(renderKustomize("clusters/home"))
);
const renderConsoleBase = Effect.runSync(
  Effect.cached(renderKustomize("deploy/console/base"))
);

const EXPECTED_TOLERATIONS = ["not-ready", "unreachable"].map((key) => ({
  effect: "NoExecute",
  key: `node.kubernetes.io/${key}`,
  operator: "Exists",
  tolerationSeconds: 30,
}));

const PROXY_GROUP = "homelab-ingress";
const PROXY_LABELS = {
  "tailscale.com/parent-resource": PROXY_GROUP,
  "tailscale.com/parent-resource-type": "proxygroup",
};

// These hubs use their own proxies so they work before the ProxyGroup is installed.
const STANDALONE_INGRESSES: ReadonlySet<string> = new Set([
  "agents/cliproxyapi-personal",
  "agents/cliproxyapi-work",
]);

const expectedProxyGroup = ({ metadata }: K8sObject): string | undefined =>
  STANDALONE_INGRESSES.has(`${metadata?.namespace}/${metadata?.name}`)
    ? undefined
    : PROXY_GROUP;

const proxyGroupIngressViolations = (
  homeDocs: readonly K8sObject[]
): readonly string[] => {
  const ingresses = homeDocs.filter(
    (doc) =>
      doc.kind === "Ingress" && doc.spec?.ingressClassName === "tailscale"
  );
  if (
    !ingresses.some(
      (doc) =>
        doc.metadata?.namespace === "agents" && doc.metadata?.name === "console"
    ) ||
    ingresses.some(
      (doc) =>
        doc.metadata?.annotations?.["tailscale.com/proxy-group"] !==
          expectedProxyGroup(doc) ||
        doc.metadata?.annotations?.["tailscale.com/proxy-class"] !== undefined
    )
  ) {
    return [
      "Home Tailscale Ingresses must use homelab-ingress unless listed as standalone",
    ];
  }
  return [];
};

const evictionPolicyViolations = (
  proxyClasses: readonly K8sObject[],
  consoleBaseDocs: readonly K8sObject[]
): readonly string[] => {
  const [base, ingressProxy] = proxyClasses;
  const deployment = consoleBaseDocs.find(
    (doc) => doc.kind === "Deployment" && doc.metadata?.name === "console"
  );
  if (!(base && ingressProxy && deployment)) {
    return [
      "Console fast-eviction policy is missing, inconsistent, or changes the default",
    ];
  }
  const basePod = asObject(asObject(asObject(base.spec).statefulSet).pod);
  const ingressPod = asObject(
    asObject(asObject(ingressProxy.spec).statefulSet).pod
  );
  const { topologySpreadConstraints, ...proxyWithoutSpread } = ingressPod;
  const deploymentTolerations = asObject(
    asObject(asObject(deployment.spec).template).spec
  ).tolerations;

  if (
    base.metadata?.name !== "homelab" ||
    ingressProxy.metadata?.name !== PROXY_GROUP ||
    Boolean(basePod.tolerations) ||
    !isDeepStrictEqual(proxyWithoutSpread, basePod) ||
    !isDeepStrictEqual(topologySpreadConstraints, [
      {
        labelSelector: { matchLabels: PROXY_LABELS },
        maxSkew: 1,
        topologyKey: "kubernetes.io/hostname",
        whenUnsatisfiable: "ScheduleAnyway",
      },
    ]) ||
    !isDeepStrictEqual(deploymentTolerations, EXPECTED_TOLERATIONS)
  ) {
    return [
      "Console fast-eviction policy is missing, inconsistent, or changes the default",
    ];
  }
  return [];
};

it.live(
  "rendered manifests use the HA ProxyGroup and preserve Console fast eviction",
  () =>
    Effect.gen(function* verifyConsoleEvictionContract() {
      const fs = yield* FileSystem.FileSystem;
      const homeDocs = yield* renderHome;
      assert.deepEqual(proxyGroupIngressViolations(homeDocs), []);

      const [group] = parseYamlDocs(
        yield* fs.readFileString(
          `${REPO_ROOT}/deploy/tailscale/proxygroup.yaml`
        )
      );
      assert.equal(group?.kind, "ProxyGroup");
      assert.equal(group?.metadata?.name, PROXY_GROUP);
      assert.equal(group?.spec?.type, "ingress");
      assert.equal(group?.spec?.proxyClass, PROXY_GROUP);
      assert.isAbove(Number(group?.spec?.replicas), 1);
      assert.deepEqual(group?.spec?.tags, ["tag:k8s-proxy"]);

      const policy = homeDocs.find(
        (doc) =>
          doc.kind === "NetworkPolicy" &&
          doc.metadata?.namespace === "agents" &&
          doc.metadata?.name === "allow-tailscale-to-console"
      );
      assert.deepEqual(policy?.spec?.ingress, [
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
              podSelector: { matchLabels: PROXY_LABELS },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
              podSelector: {
                matchLabels: {
                  "tailscale.com/parent-resource": "console",
                  "tailscale.com/parent-resource-ns": "agents",
                  "tailscale.com/parent-resource-type": "ingress",
                },
              },
            },
          ],
          ports: [{ port: 8788, protocol: "TCP" }],
        },
      ]);

      const proxyClassYaml = yield* fs.readFileString(
        `${REPO_ROOT}/deploy/tailscale/proxyclass.yaml`
      );
      const proxyClasses = parseYamlDocs(proxyClassYaml);
      const consoleBaseDocs = yield* renderConsoleBase;
      assert.deepEqual(
        evictionPolicyViolations(proxyClasses, consoleBaseDocs),
        []
      );
    }).pipe(Effect.provide(liveLayer))
);

it.live(
  "rejects missing ProxyGroup annotations, stale proxy classes, and mutated eviction policy",
  () =>
    Effect.gen(function* verifyConsoleEvictionRejections() {
      const fs = yield* FileSystem.FileSystem;
      const homeDocs = yield* renderHome;
      const proxyClassYaml = yield* fs.readFileString(
        `${REPO_ROOT}/deploy/tailscale/proxyclass.yaml`
      );
      const proxyClasses = parseYamlDocs(proxyClassYaml);
      const consoleBaseDocs = yield* renderConsoleBase;

      const withExtraIngress: readonly K8sObject[] = [
        ...homeDocs,
        {
          kind: "Ingress",
          metadata: {
            annotations: { "tailscale.com/proxy-class": "homelab-console" },
            name: "other",
            namespace: "agents",
          },
          spec: { ingressClassName: "tailscale" },
        },
      ];
      assert.isNotEmpty(proxyGroupIngressViolations(withExtraIngress));

      const withoutAnnotation = homeDocs.filter(
        (doc) =>
          !(
            doc.kind === "Ingress" &&
            doc.metadata?.namespace === "agents" &&
            doc.metadata?.name === "console"
          )
      );
      assert.isNotEmpty(proxyGroupIngressViolations(withoutAnnotation));

      const mutatedBase = structuredClone(proxyClasses);
      const basePod = asObject(
        asObject(asObject(mutatedBase[0]?.spec).statefulSet).pod
      );
      basePod.tolerations = EXPECTED_TOLERATIONS;
      assert.isNotEmpty(evictionPolicyViolations(mutatedBase, consoleBaseDocs));

      const missingTolerations = structuredClone(consoleBaseDocs).map((doc) => {
        if (doc.kind === "Deployment" && doc.metadata?.name === "console") {
          const spec = asObject(doc.spec);
          const template = asObject(spec.template);
          const podSpec = { ...asObject(template.spec) };
          delete podSpec.tolerations;
          return {
            ...doc,
            spec: { ...spec, template: { ...template, spec: podSpec } },
          };
        }
        return doc;
      });
      assert.isNotEmpty(
        evictionPolicyViolations(proxyClasses, missingTolerations)
      );
    }).pipe(Effect.provide(liveLayer))
);
