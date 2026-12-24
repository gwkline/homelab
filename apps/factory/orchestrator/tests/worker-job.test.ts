// Port of tests/worker-job.test.sh: the worker Job follows its RunProfile, has a
// TTL and storage limits, runs restricted, and gives the GitHub token only to
// the clone initContainer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Result } from "effect";
import { test } from "vitest";
import { parseAllDocuments } from "yaml";

import { buildWorkerJob } from "../worker-job.ts";
import type { WorkerJobError, WorkerJobManifest } from "../worker-job.ts";

// The two profiles the cluster applies (deploy/factory/base/profile-*.yaml),
// with their resources and capability sets unchanged.
interface TestProfile {
  activeDeadlineSeconds: number;
  backoffLimit: number;
  capabilities: readonly string[];
  image: string;
  name: string;
  priorityClassName: string;
  resources: {
    limits: Record<string, string>;
    requests: Record<string, string>;
  };
  serviceAccount: string;
  ttlSecondsAfterFinished: number;
  workSizeLimit: string;
}

const codePrProfile: TestProfile = {
  activeDeadlineSeconds: 3600,
  backoffLimit: 0,
  capabilities: ["git", "node", "rust", "python", "public-https"],
  image: "ghcr.io/gwkline/homelab/factory/worker:latest",
  name: "code-pr",
  priorityClassName: "homelab-batch",
  resources: {
    limits: { cpu: "2", "ephemeral-storage": "16Gi", memory: "12Gi" },
    requests: { cpu: "500m", "ephemeral-storage": "2Gi", memory: "512Mi" },
  },
  serviceAccount: "factory-worker",
  ttlSecondsAfterFinished: 86_400,
  workSizeLimit: "12Gi",
};

const securityProfile: TestProfile = {
  activeDeadlineSeconds: 3600,
  backoffLimit: 0,
  capabilities: ["git", "scanners", "public-https"],
  image: "ghcr.io/gwkline/homelab/factory/security:latest",
  name: "security",
  priorityClassName: "homelab-batch",
  resources: {
    limits: { cpu: "2", "ephemeral-storage": "8Gi", memory: "4Gi" },
    requests: { cpu: "500m", "ephemeral-storage": "1Gi", memory: "512Mi" },
  },
  serviceAccount: "factory-security",
  ttlSecondsAfterFinished: 86_400,
  workSizeLimit: "4Gi",
};

const target = { issue: 7, repo: "gwkline/homelab" } as const;

const deployedProfile = (name: string): unknown => {
  const manifest = parseAllDocuments(
    readFileSync(
      new URL(
        `../../../../deploy/factory/base/profile-${name}.yaml`,
        import.meta.url
      ),
      "utf-8"
    )
  )[0]?.toJS();
  return JSON.parse(manifest.data["profile.json"]);
};

test("the checked-in profiles match the rendering cases", () => {
  for (const profile of [codePrProfile, securityProfile]) {
    assert.deepEqual(deployedProfile(profile.name), profile);
    assert.equal(profile.priorityClassName, "homelab-batch");
  }
});

const request = (
  profile: TestProfile,
  extra: Readonly<Record<string, unknown>> = {}
) => ({
  briefBase64: "e30=",
  cloneRef: null,
  jobName: "factory-issue-7-1",
  profile,
  target,
  workerCommand: "opencode run",
  ...extra,
});

const render = (
  profile: TestProfile,
  extra: Readonly<Record<string, unknown>> = {}
): WorkerJobManifest => Effect.runSync(buildWorkerJob(request(profile, extra)));

const rejection = (input: unknown): WorkerJobError => {
  const result = Effect.runSync(Effect.result(buildWorkerJob(input)));
  if (Result.isSuccess(result)) {
    assert.fail("expected the worker Job input to be refused");
  }
  return result.failure;
};

const cloneOf = (job: WorkerJobManifest) => {
  const [clone] = job.spec.template.spec.initContainers;
  assert.ok(clone);
  return clone;
};

const workerOf = (job: WorkerJobManifest) => {
  const [worker] = job.spec.template.spec.containers;
  assert.ok(worker);
  return worker;
};

const envNames = (
  env: readonly { readonly name: string }[]
): readonly string[] => env.map((entry) => entry.name);

test("the Launchpad tick renders the same code-pr profile for its own repo", () => {
  const job = render(codePrProfile, {
    target: { ...target, repo: "gwkline/launchpad" },
  });
  for (const container of [cloneOf(job), workerOf(job)]) {
    assert.deepEqual(
      container.env.find(({ name }) => name === "FACTORY_REPO"),
      {
        name: "FACTORY_REPO",
        value: "gwkline/launchpad",
      }
    );
  }
});

test("each Job follows its RunProfile and carries TTL and storage limits", () => {
  for (const profile of [codePrProfile, securityProfile]) {
    const job = render(profile);

    assert.equal(
      job.spec.ttlSecondsAfterFinished,
      profile.ttlSecondsAfterFinished
    );
    assert.equal(job.spec.activeDeadlineSeconds, profile.activeDeadlineSeconds);
    assert.equal(job.spec.backoffLimit, profile.backoffLimit);
    assert.equal(
      job.spec.template.spec.serviceAccountName,
      profile.serviceAccount
    );
    assert.equal(
      job.spec.template.spec.priorityClassName,
      profile.priorityClassName
    );
    assert.equal(
      job.metadata.labels["factory.gwkline.io/profile"],
      profile.name
    );
    assert.equal(
      job.spec.template.metadata.labels["factory.gwkline.io/profile"],
      profile.name
    );
    assert.equal(job.metadata.labels["factory.gwkline.io/issue"], "7");
    assert.equal(job.metadata.namespace, "sandbox");
    assert.equal(job.metadata.name, "factory-issue-7-1");

    assert.equal(cloneOf(job).image, profile.image);
    assert.equal(workerOf(job).image, profile.image);
    assert.deepEqual(workerOf(job).resources, profile.resources);

    const work = job.spec.template.spec.volumes.find(
      (volume) => volume.name === "work"
    );
    assert.ok(work && "emptyDir" in work);
    assert.equal(work.emptyDir.sizeLimit, profile.workSizeLimit);

    assert.ok(job.spec.ttlSecondsAfterFinished > 0);
    assert.equal(
      cloneOf(job).resources.limits["ephemeral-storage"],
      profile.resources.limits["ephemeral-storage"]
    );
    assert.equal(
      workerOf(job).resources.limits["ephemeral-storage"],
      profile.resources.limits["ephemeral-storage"]
    );
  }
});

test("the pod runs restricted and the agent never receives a credential", () => {
  for (const profile of [codePrProfile, securityProfile]) {
    const job = render(profile);
    const pod = job.spec.template.spec;

    assert.deepEqual(pod.securityContext, {
      runAsNonRoot: true,
      runAsUser: 1000,
      seccompProfile: { type: "RuntimeDefault" },
    });
    assert.equal(pod.automountServiceAccountToken, false);
    for (const container of [...pod.initContainers, ...pod.containers]) {
      assert.deepEqual(container.securityContext, {
        allowPrivilegeEscalation: false,
        capabilities: { drop: ["ALL"] },
      });
    }

    const workerNames = envNames(workerOf(job).env);
    for (const forbidden of ["GH_TOKEN", "GITHUB_TOKEN", "OPENCODE_AUTH_B64"]) {
      assert.equal(workerNames.includes(forbidden), false);
    }
    assert.ok(envNames(cloneOf(job).env).includes("GH_TOKEN"));
    assert.deepEqual(
      cloneOf(job).env.find(({ name }) => name === "GH_TOKEN"),
      {
        name: "GH_TOKEN",
        valueFrom: { secretKeyRef: { name: "github-token", key: "token" } },
      }
    );
    assert.deepEqual(
      workerOf(job).volumeMounts.find(({ name }) => name === "opencode-auth"),
      {
        mountPath: "/secrets/opencode",
        name: "opencode-auth",
        readOnly: true,
      }
    );
    assert.equal(
      cloneOf(job).volumeMounts.some(({ name }) => name === "opencode-auth"),
      false
    );
  }
});

test("a profile edit reaches the next Job without touching the orchestrator", () => {
  const edited = {
    ...codePrProfile,
    resources: {
      limits: {
        ...codePrProfile.resources.limits,
        cpu: "3",
        "ephemeral-storage": "20Gi",
      },
      requests: codePrProfile.resources.requests,
    },
    ttlSecondsAfterFinished: 600,
    workSizeLimit: "15Gi",
  };
  const job = render(edited);

  assert.equal(job.spec.ttlSecondsAfterFinished, 600);
  assert.equal(workerOf(job).resources.limits.cpu, "3");
  assert.equal(workerOf(job).resources.limits["ephemeral-storage"], "20Gi");
  assert.equal(cloneOf(job).resources.limits["ephemeral-storage"], "20Gi");
  const work = job.spec.template.spec.volumes.find(
    (volume) => volume.name === "work"
  );
  assert.ok(work && "emptyDir" in work);
  assert.equal(work.emptyDir.sizeLimit, "15Gi");
});

test("a repair Job clones the PR branch and an ordinary Job names no ref", () => {
  const repair = render(codePrProfile, {
    cloneRef: "factory/issue-7/code-pr",
  });
  assert.ok(
    cloneOf(repair).env.some(
      (entry) =>
        entry.name === "FACTORY_CLONE_REF" &&
        entry.value === "factory/issue-7/code-pr"
    )
  );

  const ordinary = render(codePrProfile);
  assert.equal(
    envNames(cloneOf(ordinary).env).includes("FACTORY_CLONE_REF"),
    false
  );

  // The shell passed an unset ref as an empty string; that must stay absent.
  const empty = render(codePrProfile, { cloneRef: "" });
  assert.equal(
    envNames(cloneOf(empty).env).includes("FACTORY_CLONE_REF"),
    false
  );
});

test("an incomplete or impossible run input is refused with a typed error", () => {
  assert.equal(
    rejection(request(codePrProfile, { jobName: "Factory Issue 7" })).kind,
    "config"
  );
  assert.equal(
    rejection(request(codePrProfile, { target: { ...target, issue: 0 } })).kind,
    "config"
  );
  assert.equal(
    rejection(
      request(codePrProfile, { target: { ...target, repo: "homelab" } })
    ).kind,
    "config"
  );
  assert.equal(
    rejection(request({ ...codePrProfile, name: "review" })).kind,
    "config"
  );

  const noStorage = {
    ...codePrProfile,
    resources: {
      limits: { cpu: "2", memory: "12Gi" },
      requests: codePrProfile.resources.requests,
    },
  };
  assert.match(rejection(request(noStorage)).message, /ephemeral-storage/u);
});
