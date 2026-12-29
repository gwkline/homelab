import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

interface Manifest {
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    labels: Record<string, string>;
  };
}

interface Deployment extends Manifest {
  kind: "Deployment";
  spec: {
    replicas: number;
    selector: unknown;
    template: {
      spec: {
        topologySpreadConstraints?: unknown;
        tolerations?: unknown;
        securityContext?: unknown;
        hostNetwork: boolean;
        automountServiceAccountToken: boolean;
        priorityClassName?: string;
        containers: {
          args: string[];
          image: string;
          securityContext: unknown;
          resources: {
            requests: { memory: string };
            limits: { memory: string };
          };
        }[];
      };
    };
  };
}

interface DisruptionBudget extends Manifest {
  kind: "PodDisruptionBudget";
  spec: {
    maxUnavailable: number;
    minAvailable?: number;
    selector: unknown;
  };
}

interface Store {
  apiVersion: string;
  spec: {
    conditions: unknown;
    provider: { onepasswordSDK: { cache: { maxSize: number } } };
  };
}

interface StoreCrd extends Manifest {
  kind: "CustomResourceDefinition";
  spec: {
    versions: {
      name: string;
      served: boolean;
      schema: {
        openAPIV3Schema: {
          properties: {
            spec: {
              properties: {
                provider: {
                  properties: {
                    onepasswordSDK: {
                      properties: {
                        cache: {
                          type: string;
                          properties: {
                            ttl: { type: string };
                            maxSize: { type: string; minimum: number };
                          };
                        };
                      };
                    };
                  };
                };
              };
            };
          };
        };
      };
    }[];
  };
}

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, "utf-8");
const parse = (text: string) =>
  YAML.parseAllDocuments(text).map((doc) => doc.toJSON() as Manifest);
const isDeployment = (doc: Manifest): doc is Deployment =>
  doc.kind === "Deployment";
const isDisruptionBudget = (doc: Manifest): doc is DisruptionBudget =>
  doc.kind === "PodDisruptionBudget";
const isStoreCrd = (doc: Manifest): doc is StoreCrd =>
  doc.kind === "CustomResourceDefinition";
const documents = parse(read("deploy/eso/base/eso.yaml"));
const values = YAML.parse(read("deploy/eso/values.yaml")) as {
  leaderElect: boolean;
  scopedRBAC: boolean;
  scopedNamespace: string;
  "bitwarden-sdk-server": { enabled: boolean };
  genericTargets: { enabled: boolean };
  vault: { enableTokenCache: boolean };
};
const store = YAML.parse(
  read("deploy/github-tokens/base/secretstore.yaml")
) as Store;
const image =
  "ghcr.io/external-secrets/external-secrets:v2.15.0@sha256:6888f243e5f8f7592c6d7fae2a5547c9e33531441b47b53807b9093b25a00e31";
const context = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  readOnlyRootFilesystem: true,
  runAsNonRoot: true,
  runAsUser: 1000,
  seccompProfile: { type: "RuntimeDefault" },
};
const deployments = documents.filter(isDeployment);
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value && typeof value === "object") {
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .toSorted()
        .map((key) => [key, canonical(fields[key])])
    );
  }
  return value;
};

test("three pinned controllers retain security contexts and chart resource bounds", () => {
  assert.equal(documents.length, 47);
  assert.equal(deployments.length, 3);
  for (const doc of deployments) {
    assert.equal(doc.metadata.namespace, "external-secrets");
    const pod = doc.spec.template.spec;
    assert.equal(pod.securityContext, undefined);
    assert.equal(pod.hostNetwork, false);
    assert.equal(pod.automountServiceAccountToken, true);
    assert.equal(pod.containers.length, 1);
    const [container] = pod.containers;
    assert.ok(container);
    assert.equal(container.image, image);
    assert.deepEqual(container.securityContext, context);
    const main = doc.metadata.name === "external-secrets";
    assert.deepEqual(container.resources, {
      requests: { cpu: "10m", memory: main ? "64Mi" : "32Mi" },
      limits: { cpu: main ? "500m" : "200m", memory: main ? "256Mi" : "128Mi" },
    });
  }
});

test("all three deployments tolerate node failure and spread without requiring a second node", () => {
  assert.equal(values.leaderElect, true);
  const budgets = documents.filter(isDisruptionBudget);
  assert.equal(budgets.length, 3);
  for (const { metadata, spec } of deployments) {
    assert.equal(spec.replicas, 2, metadata.name);
    assert.deepEqual(spec.template.spec.topologySpreadConstraints, [
      {
        labelSelector: spec.selector,
        matchLabelKeys: ["pod-template-hash"],
        maxSkew: 1,
        topologyKey: "kubernetes.io/hostname",
        whenUnsatisfiable: "ScheduleAnyway",
      },
    ]);
    assert.deepEqual(
      spec.template.spec.tolerations,
      ["not-ready", "unreachable"].map((taint) => ({
        key: `node.kubernetes.io/${taint}`,
        operator: "Exists",
        effect: "NoExecute",
        tolerationSeconds: 30,
      }))
    );
    const elected = spec.template.spec.containers.some(({ args }) =>
      args.includes("--enable-leader-election=true")
    );
    assert.equal(elected, metadata.name !== "external-secrets-webhook");
    const budget = budgets.find(
      (doc) =>
        doc.metadata.namespace === metadata.namespace &&
        doc.metadata.name === `${metadata.name}-pdb`
    );
    assert.deepEqual(budget?.spec, {
      maxUnavailable: 1,
      selector: spec.selector,
    });
  }
});

test("RBAC rules, bindings, and scope match the previous reviewed bundle", () => {
  const kinds = new Set([
    "Role",
    "ClusterRole",
    "RoleBinding",
    "ClusterRoleBinding",
  ]);
  const rbac = documents
    .filter((doc) => kinds.has(doc.kind))
    .map((doc) => {
      const copy = structuredClone(doc);
      delete copy.metadata.labels["helm.sh/chart"];
      delete copy.metadata.labels["app.kubernetes.io/version"];
      return copy;
    });
  assert.equal(rbac.length, 9);
  // Includes complete rules, roleRefs, subjects and namespaces; only chart labels vary.
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(canonical(rbac)))
      .digest("hex"),
    "e51e667d81478aaffeec78419609d87e228f14b758e331180396a7dd2ea5018a"
  );
  assert.equal(values.scopedRBAC, false);
  assert.equal(values.scopedNamespace, "");
  assert.equal(values["bitwarden-sdk-server"].enabled, false);
  assert.equal(values.genericTargets.enabled, false);
  assert.equal(values.vault.enableTokenCache, false);
});

test("bounded SDK cache conforms to served CRD without widening authority", () => {
  assert.deepEqual(store.spec.provider.onepasswordSDK, {
    vault: "homelab",
    cache: { ttl: "15m", maxSize: 128 },
    auth: {
      serviceAccountSecretRef: {
        namespace: "external-secrets",
        name: "onepassword-service-account",
        key: "token",
      },
    },
  });
  // Mirrors deploy/github-tokens/base/secretstore.yaml. `backup` was a
  // deliberate widening for the NAS offsite backup; see docs/secrets-inventory.md.
  assert.deepEqual(store.spec.conditions, [
    {
      namespaces: [
        "agents",
        "backup",
        "database",
        "sandbox",
        "tailscale",
        "work",
      ],
    },
  ]);
  for (const name of ["clustersecretstores", "secretstores"]) {
    const crd = documents
      .filter(isStoreCrd)
      .find((doc) => doc.metadata.name === `${name}.external-secrets.io`);
    assert.ok(crd, `missing CRD for ${name}`);
    const version = crd.spec.versions.find(
      (entry) => entry.name === store.apiVersion.split("/")[1]
    );
    assert.ok(version, `no served version matching ${store.apiVersion}`);
    assert.equal(version.served, true);
    const schema =
      version.schema.openAPIV3Schema.properties.spec.properties.provider
        .properties.onepasswordSDK.properties.cache;
    assert.equal(schema.type, "object");
    assert.equal(schema.properties.ttl.type, "string");
    assert.equal(schema.properties.maxSize.type, "integer");
    assert.ok(
      store.spec.provider.onepasswordSDK.cache.maxSize >=
        schema.properties.maxSize.minimum
    );
  }
});

test("kustomize retains effective memory bounds and platform priority", () => {
  const effective = parse(
    execFileSync("kubectl", ["kustomize", `${root}deploy/eso/base`], {
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    })
  );
  const controllers = effective.filter(isDeployment);
  assert.equal(controllers.length, 3);
  for (const doc of controllers) {
    const pod = doc.spec.template.spec;
    const [container] = pod.containers;
    assert.ok(container);
    assert.equal(pod.priorityClassName, "homelab-platform");
    assert.deepEqual(container.securityContext, context);
    if (doc.metadata.name === "external-secrets") {
      assert.equal(container.resources.requests.memory, "128Mi");
      assert.equal(container.resources.limits.memory, "768Mi");
    }
  }
});

test(
  "exact chart archive renders deterministically and matches checked-in YAML",
  {
    skip:
      !process.env.ESO_CHART_ARCHIVE &&
      "set ESO_CHART_ARCHIVE to the verified 2.15.0 archive",
  },
  () => {
    const archive = process.env.ESO_CHART_ARCHIVE;
    assert.ok(archive);
    const args = [
      "template",
      "external-secrets",
      archive,
      "--namespace",
      "external-secrets",
      "--kube-version",
      "1.34.0",
      "--include-crds",
      "--values",
      `${root}deploy/eso/values.yaml`,
    ];
    const render = () =>
      execFileSync("helm", args, {
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
      });
    const first = render();
    assert.equal(render(), first);
    assert.deepEqual(parse(first), documents);
  }
);
