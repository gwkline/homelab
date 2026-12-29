import { execFileSync } from "node:child_process";

import { stringify } from "yaml";

import { emailTriageAlerts } from "../victoriametrics/email-triage-alerts.ts";
import {
  legacyTriageImage,
  manifests,
  triageImageRepository,
} from "./manifests.ts";

const imagePrefix = `${triageImageRepository}@sha256:`;
const placeholder = /^(?<pattern>.{1,8})\k<pattern>+$/u;

const verifyPublish = (image: string, revision: string) => {
  execFileSync("cosign", [
    "verify",
    "--certificate-identity",
    "https://github.com/gwkline/homelab/.github/workflows/ci.yaml@refs/heads/main",
    "--certificate-oidc-issuer",
    "https://token.actions.githubusercontent.com",
    "--certificate-github-workflow-sha",
    revision,
    image,
  ]);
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

export const stageEmailTriage = (
  image: string,
  revision: string,
  verify = verifyPublish,
  storage: "longhorn" | "local-path" = "longhorn"
) => {
  const cronJob = approvedCronJob(image, revision, verify);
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
  const isLocal = storage === "local-path";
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
    ...manifests["health.yaml"],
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
  return JSON.stringify([
    { op: "test", path: "/spec/suspend", value: true },
    { op: "test", path: `${containerPath}/image`, value: image },
    { op: "test", path: `${containerPath}/args`, value: ["--dry-run"] },
    {
      op: "test",
      path: `${containerPath}/env/${modeIndex}`,
      value: { name: "TRIAGE_MODE", value: "dry-run" },
    },
    { op: "replace", path: "/spec/suspend", value: false },
  ]);
};

if (import.meta.main) {
  const [image = "", revision = "", option, ...extra] = process.argv.slice(2);
  try {
    if (
      extra.length > 0 ||
      (option && option !== "--local-path" && option !== "--shadow")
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
            option === "--local-path" ? "local-path" : "longhorn"
          )
    );
  } catch {
    process.stderr.write(
      "Could not stage email-triage: require a non-legacy digest signed by main CI for the approved release commit.\n"
    );
    process.exitCode = 1;
  }
}
