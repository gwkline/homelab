// Offline contract for Console fast eviction and the Tailscale route profiles.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Predicate } from "effect";
import { assert } from "vitest";
import YAML from "yaml";

import { renderCoreRoute } from "../../../scripts/ci/render-manifests.ts";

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
const CORE_CLASS = "homelab-core-standalone";
const coreRoutes = [
  ["executor", "agents", "executor"],
  ["console", "agents", "console"],
  ["t3code", "agents", "t3code-0"],
  ["work-t3code", "work", "work-t3code-0"],
  ["email-classifier", "email-agent", "email-classifier"],
  ["knowledge", "agents", "knowledge"],
] as const;
const classAnnotation = "tailscale.com/proxy-class";
const groupAnnotation = "tailscale.com/proxy-group";
const PROXY_LABELS = {
  "tailscale.com/parent-resource": PROXY_GROUP,
  "tailscale.com/parent-resource-type": "proxygroup",
};
const standaloneConsoleLabels = {
  "tailscale.com/parent-resource": "console",
  "tailscale.com/parent-resource-ns": "agents",
  "tailscale.com/parent-resource-type": "ingress",
};

const standaloneIngressViolations = (
  homeDocs: readonly K8sObject[]
): readonly string[] => {
  const ingresses = homeDocs.filter(
    (doc) =>
      doc.kind === "Ingress" && doc.spec?.ingressClassName === "tailscale"
  );
  if (
    !coreRoutes
      .filter(([app]) => app !== "executor" && app !== "knowledge")
      .every(([, ns, name]) =>
        ingresses.some(
          (doc) => doc.metadata?.namespace === ns && doc.metadata?.name === name
        )
      ) ||
    ingresses.some(({ metadata }) => {
      const core = coreRoutes.some(
        ([, ns, name]) => metadata?.namespace === ns && metadata?.name === name
      );
      return (
        metadata?.annotations?.[groupAnnotation] !== undefined ||
        metadata?.annotations?.[classAnnotation] !==
          (core ? CORE_CLASS : undefined)
      );
    })
  ) {
    return ["Home Tailscale Ingresses must use the standalone profile"];
  }
  return [];
};

const consolePolicyMatches = (
  docs: readonly K8sObject[],
  labels: Readonly<Record<string, string>>
): boolean => {
  const policy = docs.find(
    (doc) =>
      doc.kind === "NetworkPolicy" &&
      doc.metadata?.namespace === "agents" &&
      doc.metadata?.name === "allow-tailscale-to-console"
  );
  return isDeepStrictEqual(policy?.spec?.ingress, [
    {
      from: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
          },
          podSelector: { matchLabels: labels },
        },
      ],
      ports: [{ port: 8788, protocol: "TCP" }],
    },
  ]);
};

const evictionPolicyViolations = (
  proxyClasses: readonly K8sObject[],
  consoleBaseDocs: readonly K8sObject[]
): readonly string[] => {
  const [base, standaloneProxy, ingressProxy] = proxyClasses;
  const deployment = consoleBaseDocs.find(
    (doc) => doc.kind === "Deployment" && doc.metadata?.name === "console"
  );
  if (!(base && standaloneProxy && ingressProxy && deployment)) {
    return [
      "Console fast-eviction policy is missing, inconsistent, or changes the default",
    ];
  }
  const basePod = asObject(asObject(asObject(base.spec).statefulSet).pod);
  const { nodeSelector, ...standaloneWithoutPin } = asObject(
    asObject(asObject(standaloneProxy.spec).statefulSet).pod
  );
  const ingressPod = asObject(
    asObject(asObject(ingressProxy.spec).statefulSet).pod
  );
  const { topologySpreadConstraints, ...proxyWithoutSpread } = ingressPod;
  const deploymentTolerations = asObject(
    asObject(asObject(deployment.spec).template).spec
  ).tolerations;

  if (
    base.metadata?.name !== "homelab" ||
    standaloneProxy.metadata?.name !== CORE_CLASS ||
    ingressProxy.metadata?.name !== PROXY_GROUP ||
    Boolean(basePod.nodeSelector) ||
    Boolean(basePod.tolerations) ||
    !isDeepStrictEqual(standaloneWithoutPin, basePod) ||
    !isDeepStrictEqual(nodeSelector, { "kubernetes.io/hostname": "agent-1" }) ||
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
  "renders standalone by default and preserves Console fast eviction",
  () =>
    Effect.gen(function* verifyConsoleEvictionContract() {
      const fs = yield* FileSystem.FileSystem;
      const homeDocs = yield* renderHome;
      assert.deepEqual(standaloneIngressViolations(homeDocs), []);
      assert.isTrue(consolePolicyMatches(homeDocs, standaloneConsoleLabels));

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

it.effect.each(coreRoutes)(
  "renders %s one route at a time for standalone and opt-in HA",
  ([app, namespace, name]) =>
    Effect.gen(function* verifyProfile() {
      const standalone = parseYamlDocs(
        yield* renderCoreRoute("standalone", app)
      );
      const ha = parseYamlDocs(yield* renderCoreRoute("ha", app));
      const [standaloneIngress] = standalone.slice(-1);
      const [haIngress] = ha.slice(-1);
      assert.equal(standaloneIngress?.kind, "Ingress");
      assert.equal(haIngress?.kind, "Ingress");
      assert.equal(haIngress?.metadata?.name, name);
      assert.equal(haIngress?.metadata?.namespace, namespace);
      assert.deepEqual(haIngress?.spec, standaloneIngress?.spec);
      assert.deepEqual(standaloneIngress?.metadata?.annotations, {
        [classAnnotation]: CORE_CLASS,
        "tailscale.com/tags": "tag:k8s-operator",
      });
      assert.deepEqual(haIngress?.metadata?.annotations, {
        [groupAnnotation]: PROXY_GROUP,
        "tailscale.com/tags": "tag:k8s-operator",
      });
      assert.lengthOf(standalone, app === "console" ? 2 : 1);
      assert.lengthOf(ha, standalone.length);
      if (app === "console") {
        assert.isTrue(
          consolePolicyMatches(standalone, standaloneConsoleLabels)
        );
        assert.isTrue(consolePolicyMatches(ha, PROXY_LABELS));
        assert.isFalse(consolePolicyMatches(standalone, PROXY_LABELS));
        assert.isFalse(consolePolicyMatches(ha.slice(1), PROXY_LABELS));
      }
    }).pipe(Effect.provide(liveLayer))
);

it.live(
  "rejects missing standalone ingress, stale proxy classes, and mutated eviction policy",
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
      assert.isNotEmpty(standaloneIngressViolations(withExtraIngress));

      const withoutAnnotation = homeDocs.filter(
        (doc) =>
          !(
            doc.kind === "Ingress" &&
            doc.metadata?.namespace === "agents" &&
            doc.metadata?.name === "console"
          )
      );
      assert.isNotEmpty(standaloneIngressViolations(withoutAnnotation));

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
