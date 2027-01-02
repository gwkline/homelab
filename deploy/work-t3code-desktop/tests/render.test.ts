import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { buildSync } from "esbuild";
import YAML from "yaml";

import { deployerTargets } from "../../../tools/apps-iac/src/deployer-boundary.ts";

interface ClaimSpec {
  resources: { requests: { storage: string } };
}

interface PodSpec {
  nodeSelector: Record<string, string>;
  automountServiceAccountToken: boolean;
  securityContext: {
    seccompProfile: { type: string; localhostProfile?: string };
    appArmorProfile: { localhostProfile: string };
  };
  containers: {
    securityContext: {
      allowPrivilegeEscalation: boolean;
      capabilities: { drop: string[] };
      readOnlyRootFilesystem?: boolean;
    };
    resources: { limits: { memory: string; "ephemeral-storage": string } };
    env: {
      name: string;
      value?: string;
      valueFrom?: { configMapKeyRef: { name: string } };
    }[];
    volumeMounts: { mountPath: string }[];
  }[];
  volumes: {
    name: string;
    persistentVolumeClaim?: { claimName: string };
    hostPath?: unknown;
    configMap?: { defaultMode: number };
  }[];
}

interface ManifestFields {
  ConfigMap: { data: Record<string, string> };
  NetworkPolicy: {
    spec: {
      egress: {
        ports: { port: number; protocol: string }[];
        to: { ipBlock?: { cidr: string } }[];
      }[];
    };
  };
  PersistentVolumeClaim: { spec: ClaimSpec };
  Role: {
    rules: { resources: string[]; resourceNames?: string[]; verbs: string[] }[];
  };
  StatefulSet: {
    spec: {
      template: { spec: PodSpec };
      volumeClaimTemplates: { metadata: { name: string }; spec: ClaimSpec }[];
    };
  };
}

type Manifest = {
  [Kind in keyof ManifestFields]: ManifestFields[Kind] & {
    kind: Kind;
    metadata: { name: string; namespace?: string };
  };
}[keyof ManifestFields];
type ManifestOf<K extends Manifest["kind"]> = Extract<Manifest, { kind: K }>;

const parse = (text: string) =>
  YAML.parseAllDocuments(text).map((doc) => doc.toJS() as Manifest);

const render = (path: string) =>
  parse(execFileSync("kubectl", ["kustomize", path], { encoding: "utf-8" }));

const object = <K extends keyof ManifestFields>(
  docs: readonly Manifest[],
  kind: K,
  name: string
) => {
  const found = docs.filter(
    (doc): doc is ManifestOf<K> =>
      doc.kind === kind && doc.metadata.name === name
  );
  assert.equal(found.length, 1, `${kind}/${name} must be unique`);
  const [match] = found;
  assert.ok(match);
  return match;
};

const work = render("deploy/work-t3code-desktop/base");
const instance = object(work, "StatefulSet", "work-t3code-desktop");
const pod = instance.spec.template.spec;
const [container] = pod.containers;
assert.ok(container);
const env = Object.fromEntries(
  container.env.map((entry) => [entry.name, entry])
);
assert.equal(pod.nodeSelector["kubernetes.io/hostname"], "gkline-desktop");
assert.equal(pod.automountServiceAccountToken, false);
assert.equal(pod.securityContext.seccompProfile.type, "RuntimeDefault");
assert.equal(container.securityContext.allowPrivilegeEscalation, false);
assert.equal(container.securityContext.readOnlyRootFilesystem, true);
assert.deepEqual(container.securityContext.capabilities.drop, ["ALL"]);
assert.equal(container.resources.limits.memory, "38Gi");
assert.equal(container.resources.limits["ephemeral-storage"], "16Gi");
assert.equal(
  env.DOCKER_VM_HOST?.valueFrom?.configMapKeyRef.name,
  "work-docker-desktop-endpoint"
);
assert.equal(env.DOCKER_HOST?.value, "tcp://$(DOCKER_VM_HOST):2376");
assert.equal(env.DOCKER_TLS_VERIFY?.value, "1");
assert.equal(
  env.DOCKER_CERT_PATH?.value,
  "/home/node/.t3/tools/work-desktop-vm/tls"
);
assert.equal(env.WORK_RESOURCE_GUARD?.value, "1");
assert.equal(env.WORK_GUARD_START_GIB?.value, "25");
assert.equal(env.WORK_GUARD_STOP_GIB?.value, "20");
assert.equal(
  pod.volumes.find((v) => v.name === "data")?.persistentVolumeClaim?.claimName,
  "data-work-t3code-desktop"
);
assert.equal(
  pod.volumes.find((v) => v.name === "t3state")?.persistentVolumeClaim
    ?.claimName,
  "t3state-work-t3code-desktop"
);
assert.equal(
  pod.volumes.some((v) => v.hostPath),
  false
);
assert.equal(
  pod.volumes.find((v) => v.name === "work-vm-cli")?.configMap?.defaultMode,
  365
);
assert.deepEqual(
  container.volumeMounts.find((v) => v.mountPath === "/usr/local/bin/work-vm"),
  {
    mountPath: "/usr/local/bin/work-vm",
    name: "work-vm-cli",
    readOnly: true,
    subPath: "work-vm",
  }
);
assert.equal(
  object(work, "ConfigMap", "work-docker-desktop-endpoint").data.host,
  "10.42.1.1"
);
const workVmBundle = readFileSync(
  "deploy/work-t3code-desktop/base/work-vm-client.mjs",
  "utf-8"
);
assert.equal(
  object(work, "ConfigMap", "work-desktop-vm-cli").data["work-vm"],
  workVmBundle
);
const { outputFiles } = buildSync({
  banner: { js: "#!/usr/bin/env node" },
  bundle: true,
  entryPoints: ["work-vm-client.ts"],
  absWorkingDir: new URL("../../work-docker-vm/", import.meta.url).pathname,
  format: "esm",
  minify: true,
  platform: "node",
  target: "node24",
  write: false,
});
assert.ok(Buffer.byteLength(workVmBundle) < 1024 * 1024);
assert.ok(
  outputFiles[0]?.text === workVmBundle,
  "work-vm bundle is stale; run npm run build:work-vm-configmap -w @homelab/work-docker-vm"
);
assert.equal(
  object(work, "PersistentVolumeClaim", "data-work-t3code-desktop").spec
    .resources.requests.storage,
  "250Gi"
);
assert.equal(
  object(work, "PersistentVolumeClaim", "t3state-work-t3code-desktop").spec
    .resources.requests.storage,
  "100Gi"
);
const personal = object(
  render("deploy/t3code-desktop/base"),
  "StatefulSet",
  "t3code-desktop"
);
assert.equal(
  personal.spec.template.spec.containers[0]?.securityContext
    .readOnlyRootFilesystem,
  true
);
assert.equal(
  personal.spec.template.spec.containers[0]?.resources.limits.memory,
  "18Gi"
);
assert.equal(personal.spec.volumeClaimTemplates[0]?.metadata.name, "data");
assert.equal(
  personal.spec.volumeClaimTemplates[0]?.spec.resources.requests.storage,
  "250Gi"
);
assert.equal(
  personal.spec.template.spec.securityContext.seccompProfile.localhostProfile,
  "chrome-sandbox-seccomp.json"
);
assert.equal(
  personal.spec.template.spec.securityContext.appArmorProfile.localhostProfile,
  "cri-containerd-t3"
);
const [nodeAddresses] = parse(
  readFileSync("clusters/home/node/node.yaml", "utf-8")
);
assert.ok(nodeAddresses?.kind === "ConfigMap");
const apiCidrs = [
  "10.43.0.1/32",
  ...["ip", "server-2", "server-3", "api-vip"].map((key) => {
    const address = nodeAddresses.data[key];
    assert.ok(address, key);
    return `${address}/32`;
  }),
];
for (const [overlay, policyNames] of [
  [
    "clusters/home",
    ["agents-egress-kube-api", "console-kube-api", "console-actions"],
  ],
  ["deploy/console/trial", ["console-kube-api", "console-actions"]],
] as const) {
  const docs = render(overlay);
  for (const name of policyNames) {
    const [apiRule] = object(docs, "NetworkPolicy", name).spec.egress;
    assert.deepEqual(
      apiRule?.to.map((peer) => peer.ipBlock?.cidr),
      apiCidrs
    );
    assert.deepEqual(apiRule?.ports, [
      { port: 443, protocol: "TCP" },
      { port: 6443, protocol: "TCP" },
    ]);
  }
}
const rbac = parse(readFileSync("deploy/deployer/base/rbac.yaml", "utf-8"));
const workRole = rbac.find(
  (doc): doc is ManifestOf<"Role"> =>
    doc.kind === "Role" && doc.metadata.namespace === "work"
);
assert.ok(workRole);
const configRule = workRole.rules.find((rule) =>
  rule.resources.includes("configmaps")
);
assert.ok(configRule);
assert.deepEqual(configRule.resourceNames, [
  "work-docker-desktop-endpoint",
  "work-desktop-vm-cli",
]);
assert.deepEqual(configRule.verbs, ["get", "patch"]);
assert.equal(
  workRole.rules.some((rule) => rule.resources.includes("secrets")),
  false
);
assert.deepEqual(deployerTargets["deploy/t3code-desktop/base"], [
  "StatefulSet",
  "ConfigMap",
  "NetworkPolicy",
]);
assert.deepEqual(deployerTargets["deploy/work-t3code-desktop/base"], [
  "StatefulSet",
  "ConfigMap",
]);
console.log(
  "Desktop work VM, isolation, memory, claims and personal sandbox render correctly"
);
