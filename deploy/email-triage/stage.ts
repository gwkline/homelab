import { execFileSync } from "node:child_process";

import { stringify } from "yaml";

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

export const stageEmailTriage = (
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
  return [
    ...manifests["storageclass.yaml"],
    ...manifests["pvc.yaml"],
    ...manifests["netpol.yaml"],
    ...manifests["health.yaml"],
    cronJob,
  ]
    .map((document) => stringify(document))
    .join("---\n");
};

if (import.meta.main) {
  const [image = "", revision = ""] = process.argv.slice(2);
  try {
    process.stdout.write(stageEmailTriage(image, revision));
  } catch {
    process.stderr.write(
      "Could not stage email-triage: require a non-legacy digest signed by main CI for the approved release commit.\n"
    );
    process.exitCode = 1;
  }
}
