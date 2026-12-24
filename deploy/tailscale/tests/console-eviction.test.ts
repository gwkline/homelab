// Offline contract for Console fast-eviction and dedicated Tailscale ProxyClass.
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

const CONTROL_PLANE_AFFINITY = {
  nodeAffinity: {
    requiredDuringSchedulingIgnoredDuringExecution: {
      nodeSelectorTerms: [
        {
          matchExpressions: [
            {
              key: "node-role.kubernetes.io/control-plane",
              operator: "Exists",
            },
          ],
        },
      ],
    },
  },
};

const consoleProxyClassIngressViolations = (
  homeDocs: readonly K8sObject[]
): readonly string[] => {
  const matching = homeDocs.filter(
    (doc) =>
      doc.kind === "Ingress" &&
      doc.metadata?.annotations?.["tailscale.com/proxy-class"] ===
        "homelab-console"
  );
  if (
    matching.length !== 1 ||
    matching[0]?.metadata?.namespace !== "agents" ||
    matching[0]?.metadata?.name !== "console"
  ) {
    return [
      "homelab-console proxy-class must be attached solely to Ingress agents/console",
    ];
  }
  return [];
};

const evictionPolicyViolations = (
  proxyClasses: readonly K8sObject[],
  consoleBaseDocs: readonly K8sObject[]
): readonly string[] => {
  const [base, consoleProxy] = proxyClasses;
  const deployment = consoleBaseDocs.find(
    (doc) => doc.kind === "Deployment" && doc.metadata?.name === "console"
  );
  if (!(base && consoleProxy && deployment)) {
    return [
      "Console fast-eviction policy is missing, inconsistent, or changes the default",
    ];
  }
  const basePod = asObject(asObject(asObject(base.spec).statefulSet).pod);
  const consolePod = asObject(
    asObject(asObject(consoleProxy.spec).statefulSet).pod
  );
  const { affinity, ...proxyWithoutAffinity } = consolePod;
  const deploymentTolerations = asObject(
    asObject(asObject(deployment.spec).template).spec
  ).tolerations;

  if (
    base.metadata?.name !== "homelab" ||
    consoleProxy.metadata?.name !== "homelab-console" ||
    Boolean(basePod.tolerations) ||
    !isDeepStrictEqual(proxyWithoutAffinity, basePod) ||
    !isDeepStrictEqual(affinity, CONTROL_PLANE_AFFINITY) ||
    !isDeepStrictEqual(deploymentTolerations, EXPECTED_TOLERATIONS)
  ) {
    return [
      "Console fast-eviction policy is missing, inconsistent, or changes the default",
    ];
  }
  return [];
};

it.live(
  "rendered manifests and ProxyClass satisfy the Console fast-eviction contract",
  () =>
    Effect.gen(function* verifyConsoleEvictionContract() {
      const fs = yield* FileSystem.FileSystem;
      const homeDocs = yield* renderHome;
      assert.deepEqual(consoleProxyClassIngressViolations(homeDocs), []);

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
  "rejects missing proxy-class annotations, extra ingresses, and mutated eviction policy",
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
        },
      ];
      assert.isNotEmpty(consoleProxyClassIngressViolations(withExtraIngress));

      const withoutAnnotation = homeDocs.filter(
        (doc) =>
          !(
            doc.kind === "Ingress" &&
            doc.metadata?.namespace === "agents" &&
            doc.metadata?.name === "console"
          )
      );
      assert.isNotEmpty(consoleProxyClassIngressViolations(withoutAnnotation));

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
