import { Effect } from "effect";
import { assert, it } from "vitest";

import type { NewJobManifest } from "../src/manifest.ts";
import { OPS_IMAGE, buildNewJobManifest, jobCommand } from "../src/manifest.ts";

const request = (
  repo = "gwkline/homelab",
  command = "echo hello"
): { command: string; name: string; print: boolean; repo: string } => ({
  command,
  name: "smoke-test",
  print: false,
  repo,
});

const build = (repo?: string, command?: string): NewJobManifest =>
  Effect.runSync(buildNewJobManifest(request(repo, command)));

const container = (manifest: NewJobManifest) => {
  const [first] = manifest.spec.template.spec.containers;
  if (first === undefined) {
    assert.fail("the manifest has no container");
  }
  return first;
};

it("names the Job and labels it as a one-off homelab job", () => {
  const manifest = build();
  assert.equal(manifest.apiVersion, "batch/v1");
  assert.equal(manifest.kind, "Job");
  assert.equal(manifest.metadata.name, "smoke-test");
  assert.equal(manifest.metadata.namespace, "sandbox");
  assert.deepEqual(manifest.metadata.labels, {
    "app.kubernetes.io/part-of": "homelab",
    app: "new-job",
  });
  assert.deepEqual(manifest.spec.template.metadata.labels, {
    app: "new-job",
  });
});

it("keeps the old lifetime and retry bounds", () => {
  const manifest = build();
  assert.equal(manifest.spec.backoffLimit, 1);
  assert.equal(manifest.spec.ttlSecondsAfterFinished, 86_400);
  assert.equal(manifest.spec.template.spec.terminationGracePeriodSeconds, 120);
  assert.equal(manifest.spec.template.spec.restartPolicy, "Never");
  assert.isFalse(manifest.spec.template.spec.automountServiceAccountToken);
});

it("runs the ops image restricted, as the old Job did", () => {
  const manifest = build();
  const job = container(manifest);
  assert.equal(job.name, "job");
  assert.equal(job.image, OPS_IMAGE);
  assert.deepEqual(manifest.spec.template.spec.securityContext, {
    seccompProfile: { type: "RuntimeDefault" },
  });
  assert.deepEqual(job.securityContext, {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    runAsNonRoot: true,
    runAsUser: 1000,
  });
  assert.deepEqual(job.resources, {
    limits: { cpu: "4", memory: "4Gi" },
    requests: { cpu: "500m", memory: "1Gi" },
  });
});

it("clones the chosen repo and changes into it before the command", () => {
  const manifest = build("gwkline/launchpad", "git log --oneline -5");
  assert.deepEqual(container(manifest).env, [
    { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
    {
      name: "WORKSPACE_REPOS",
      value: "https://github.com/gwkline/launchpad.git",
    },
    {
      name: "JOB_COMMAND",
      value: jobCommand("gwkline/launchpad", "git log --oneline -5"),
    },
    { name: "HOME", value: "/tmp" },
  ]);
  assert.equal(
    container(manifest).env[2]?.value,
    "cd /data/repos/launchpad || exit 1\ngit log --oneline -5"
  );
});

it("a nested repo keeps every segment after the first slash", () => {
  const manifest = build("acme/group/repo", "true");
  assert.equal(
    container(manifest).env[2]?.value,
    "cd /data/repos/group/repo || exit 1\ntrue"
  );
});

it("mounts a workspace disk and the token as a read-only file", () => {
  const manifest = build();
  const job = container(manifest);
  assert.deepEqual(job.volumeMounts, [
    { mountPath: "/data", name: "data" },
    { mountPath: "/secrets", name: "github-token", readOnly: true },
  ]);
  assert.deepEqual(manifest.spec.template.spec.volumes, [
    { emptyDir: { sizeLimit: "5Gi" }, name: "data" },
    {
      name: "github-token",
      secret: { optional: true, secretName: "github-token" },
    },
  ]);
});

it("supplies the token as a file path, never as a value", () => {
  const { env } = container(build());
  const names = env.map((entry) => entry.name);
  assert.include(names, "GITHUB_TOKEN_FILE");
  assert.notInclude(names, "GITHUB_TOKEN");
  assert.notInclude(names, "GH_TOKEN");
  assert.equal(
    env.find((entry) => entry.name === "GITHUB_TOKEN_FILE")?.value,
    "/secrets/token"
  );
});
