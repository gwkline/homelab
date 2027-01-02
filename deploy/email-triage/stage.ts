import { execFileSync } from "node:child_process";

import { stringify } from "yaml";

import { emailTriageAlerts } from "../victoriametrics/email-triage-alerts.ts";
import {
  legacyTriageImage,
  manifests,
  triageImageRepository,
  triageMaxPerRun,
  triageStatePath,
} from "./manifests.ts";

const imagePrefix = `${triageImageRepository}@sha256:`;
const placeholder = /^(?<pattern>.{1,8})\k<pattern>+$/u;
const hostname =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/u;
const placeholderNode =
  /(?:^|[.-])(?:example|placeholder|localhost|changeme|replace-me|your-node|your-hostname|triage-node)(?:[.-]|$)/u;

const localNodeSelector = (storage: string, node: string | undefined) => {
  if (storage !== "local-path") {
    if (node !== undefined) {
      throw new Error("--node is only supported with --local-path.");
    }
    return {};
  }
  if (
    !node ||
    node.length > 63 ||
    node !== node.trim() ||
    !hostname.test(node) ||
    placeholderNode.test(node)
  ) {
    throw new Error(
      "--local-path requires --node with a valid, non-placeholder hostname label."
    );
  }
  return { nodeSelector: { "kubernetes.io/hostname": node } };
};

const verifyPublish = (image: string, revision: string) => {
  execFileSync(
    "cosign",
    [
      "verify",
      "--certificate-identity-regexp",
      String.raw`^https://github\.com/gwkline/homelab/\.github/workflows/(ci|release)\.yaml@refs/heads/main$`,
      "--certificate-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      image,
    ],
    { stdio: "ignore" }
  );
  const label = execFileSync(
    "docker",
    [
      "buildx",
      "imagetools",
      "inspect",
      image,
      "--format",
      '{{index .Image.Config.Labels "org.opencontainers.image.revision"}}',
    ],
    { encoding: "utf-8" }
  ).trim();
  if (label !== revision) {
    throw new Error(
      "Signed image revision does not match the approved release commit."
    );
  }
};

const approvedCronJob = (
  image: string,
  revision: string,
  verify = verifyPublish
) => {
  const digest = image.slice(imagePrefix.length);
  if (
    !image.startsWith(imagePrefix) ||
    !/^[a-f0-9]{64}$/u.test(digest) ||
    placeholder.test(digest) ||
    image === legacyTriageImage
  ) {
    throw new Error(
      "Supply the new email-triage image by SHA-256 digest only."
    );
  }
  if (!/^[a-f0-9]{40}$/u.test(revision) || placeholder.test(revision)) {
    throw new Error("Supply the approved main release commit SHA.");
  }
  verify(image, revision);
  const [cronJob] = structuredClone(manifests["cronjob.yaml"]);
  cronJob.spec.jobTemplate.spec.template.spec.containers[0].image = image;
  return cronJob;
};

export const stagedTriageCronJob = (
  image: string,
  revision: string,
  verify = verifyPublish,
  storage: "longhorn" | "local-path" = "longhorn",
  node?: string
) => {
  const placement = localNodeSelector(storage, node);
  const cronJob = approvedCronJob(image, revision, verify);
  const pod = cronJob.spec.jobTemplate.spec.template.spec;
  Object.assign(pod, placement);
  const isLocal = storage === "local-path";
  if (isLocal) {
    const privateState = `${triageStatePath}/private`;
    for (const entry of pod.containers[0].env) {
      if (entry.name === "TRIAGE_STATE_DIR") {
        entry.value = privateState;
      } else if (entry.name === "RUNS_DIR") {
        entry.value = `${privateState}/runs`;
      }
    }
  }
  return cronJob;
};

export const stageEmailTriage = (
  image: string,
  revision: string,
  verify = verifyPublish,
  storage: "longhorn" | "local-path" = "longhorn",
  node?: string
) => {
  const cronJob = stagedTriageCronJob(image, revision, verify, storage, node);
  const placement = localNodeSelector(storage, node);
  const isLocal = storage === "local-path";
  const [replicated] = manifests["storageclass.yaml"];
  const className = "email-triage-local";
  const local = {
    apiVersion: replicated.apiVersion,
    kind: replicated.kind,
    metadata: { name: className },
    provisioner: "rancher.io/local-path",
    reclaimPolicy: "Retain",
    volumeBindingMode: "WaitForFirstConsumer",
  };
  const claims = manifests["pvc.yaml"].map((claim) =>
    isLocal
      ? {
          ...claim,
          spec: {
            ...claim.spec,
            accessModes: ["ReadWriteOnce"],
            storageClassName: className,
          },
        }
      : claim
  );
  return [
    isLocal ? local : replicated,
    ...claims,
    ...manifests["netpol.yaml"],
    ...manifests["health.yaml"].map((resource) =>
      "spec" in resource && "template" in resource.spec
        ? {
            ...resource,
            spec: {
              ...resource.spec,
              template: {
                ...resource.spec.template,
                spec: { ...resource.spec.template.spec, ...placement },
              },
            },
          }
        : resource
    ),
    {
      apiVersion: "v1",
      data: { "email-triage.yaml": stringify({ groups: [emailTriageAlerts] }) },
      kind: "ConfigMap",
      metadata: { name: "email-triage-alert-rules", namespace: "agents" },
    },
    cronJob,
  ]
    .map((document) => stringify(document))
    .join("---\n");
};

export const stageShadowActivation = (
  image: string,
  revision: string,
  verify = verifyPublish
) => {
  const cronJob = approvedCronJob(image, revision, verify);
  const [worker] = cronJob.spec.jobTemplate.spec.template.spec.containers;
  const containerPath = "/spec/jobTemplate/spec/template/spec/containers/0";
  const modeIndex = worker.env.findIndex(({ name }) => name === "TRIAGE_MODE");
  const batchIndex = worker.env.findIndex(({ name }) => name === "MAX_PER_RUN");
  return JSON.stringify([
    { op: "test", path: "/spec/suspend", value: true },
    { op: "test", path: `${containerPath}/image`, value: image },
    { op: "test", path: `${containerPath}/args`, value: ["--dry-run"] },
    {
      op: "test",
      path: `${containerPath}/env/${modeIndex}`,
      value: { name: "TRIAGE_MODE", value: "dry-run" },
    },
    {
      op: "test",
      path: `${containerPath}/env/${batchIndex}`,
      value: { name: "MAX_PER_RUN", value: triageMaxPerRun },
    },
    { op: "replace", path: "/spec/suspend", value: false },
  ]);
};

if (import.meta.main) {
  const [image = "", revision = "", option, nodeFlag, node, ...extra] =
    process.argv.slice(2);
  try {
    if (
      extra.length > 0 ||
      (option === "--local-path"
        ? nodeFlag !== "--node"
        : nodeFlag !== undefined ||
          (option !== undefined && option !== "--shadow"))
    ) {
      throw new Error("Unrecognized staging option.");
    }
    process.stdout.write(
      option === "--shadow"
        ? stageShadowActivation(image, revision)
        : stageEmailTriage(
            image,
            revision,
            verifyPublish,
            option === "--local-path" ? "local-path" : "longhorn",
            node
          )
    );
  } catch {
    process.stderr.write(
      "Could not stage email-triage: require a non-legacy digest signed by main CI or release for the approved release commit. Use --local-path --node <hostname> for local storage, --shadow for activation, or no option for default staging.\n"
    );
    process.exitCode = 1;
  }
}
