import { spawnSync } from "node:child_process";
import path from "node:path";

import { ProcessDown } from "@homelab/process/fake";
import { Effect } from "effect";
import { assert, it } from "vitest";
import { parse } from "yaml";

import { DEFAULT_REPO, decodeArgs } from "../src/args.ts";
import { OPS_IMAGE, buildNewJobManifest, jobCommand } from "../src/manifest.ts";
import { runNewJobCli } from "../src/run.ts";
import { renderManifest } from "../src/yaml.ts";

const MAIN = path.join(import.meta.dirname, "../src/main.ts");

// Pins the rendered Job contract, including the sandbox admission requirements.
const LEGACY_PRINT_GOLDEN = `apiVersion: batch/v1
kind: Job
metadata:
  name: smoke-test
  namespace: sandbox
  labels:
    app.kubernetes.io/part-of: homelab
    app: new-job
spec:
  backoffLimit: 1
  ttlSecondsAfterFinished: 86400
  template:
    metadata:
      labels:
        app: new-job
    spec:
      automountServiceAccountToken: false
      restartPolicy: Never
      terminationGracePeriodSeconds: 120
      securityContext:
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: job
          image: ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7
          securityContext:
            runAsNonRoot: true
            runAsUser: 1000
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
          env:
            - name: GITHUB_TOKEN_FILE
              value: /secrets/token
            - name: WORKSPACE_REPOS
              value: https://github.com/gwkline/homelab.git
            - name: JOB_COMMAND
              value: "cd /data/repos/homelab || exit 1\\necho hello"
            - name: HOME
              value: /tmp
          volumeMounts:
            - name: data
              mountPath: /data
            - name: github-token
              mountPath: /secrets
              readOnly: true
          resources:
            requests:
              cpu: "500m"
              memory: 1Gi
            limits:
              cpu: "4"
              memory: 4Gi
      volumes:
        - name: data
          emptyDir:
            sizeLimit: 5Gi
        - name: github-token
          secret:
            secretName: github-token
            optional: true
`;

// Captured verbatim from `scripts/new-job.sh --print --repo gwkline/launchpad build $'npm ci\nnpm test'`.
const LEGACY_MULTILINE_GOLDEN = `apiVersion: batch/v1
kind: Job
metadata:
  name: build
  namespace: sandbox
  labels:
    app.kubernetes.io/part-of: homelab
    app: new-job
spec:
  backoffLimit: 1
  ttlSecondsAfterFinished: 86400
  template:
    metadata:
      labels:
        app: new-job
    spec:
      automountServiceAccountToken: false
      restartPolicy: Never
      terminationGracePeriodSeconds: 120
      securityContext:
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: job
          image: ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7
          securityContext:
            runAsNonRoot: true
            runAsUser: 1000
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
          env:
            - name: GITHUB_TOKEN_FILE
              value: /secrets/token
            - name: WORKSPACE_REPOS
              value: https://github.com/gwkline/launchpad.git
            - name: JOB_COMMAND
              value: "cd /data/repos/launchpad || exit 1\\nnpm ci\\nnpm test"
            - name: HOME
              value: /tmp
          volumeMounts:
            - name: data
              mountPath: /data
            - name: github-token
              mountPath: /secrets
              readOnly: true
          resources:
            requests:
              cpu: "500m"
              memory: 1Gi
            limits:
              cpu: "4"
              memory: 4Gi
      volumes:
        - name: data
          emptyDir:
            sizeLimit: 5Gi
        - name: github-token
          secret:
            secretName: github-token
            optional: true
`;

const runCli = (args: readonly string[]) =>
  spawnSync(process.execPath, [MAIN, ...args], { encoding: "utf-8" });

const invoke = (args: readonly string[]) => {
  const result = Effect.runSync(
    runNewJobCli(args).pipe(Effect.provide(ProcessDown))
  );
  return {
    status: result.exitCode,
    stderr: result.stderr.map((line) => `${line}\n`).join(""),
    stdout: result.stdout.map((line) => `${line}\n`).join(""),
  };
};

it("matches the --print golden manifest for the default repo", () => {
  assert.equal(DEFAULT_REPO, "gwkline/homelab");
  assert.equal(
    OPS_IMAGE,
    "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7"
  );
  assert.equal(
    jobCommand(DEFAULT_REPO, "echo hello"),
    "cd /data/repos/homelab || exit 1\necho hello"
  );

  const result = runCli(["--print", "smoke-test", "echo hello"]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(parse(result.stdout), parse(LEGACY_PRINT_GOLDEN));
});

it("matches the --print golden for --repo and multiline commands", () => {
  const result = invoke([
    "--print",
    "--repo",
    "gwkline/launchpad",
    "build",
    "npm ci\nnpm test",
  ]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(parse(result.stdout), parse(LEGACY_MULTILINE_GOLDEN));
});

it("round-trips commands containing quotes, colons, tabs and backslashes through YAML", () => {
  const command = `echo "a: b\tc" && printf '%s\\\\n' 'hello'`;
  const request = Effect.runSync(decodeArgs(["--print", "tricky", command]));
  const manifest = Effect.runSync(buildNewJobManifest(request));
  const rendered = renderManifest(manifest);
  const parsed = parse(rendered) as {
    spec: {
      template: {
        spec: {
          containers: { env: { name: string; value: string }[] }[];
        };
      };
    };
  };
  const jobCmd = parsed.spec.template.spec.containers[0]?.env.find(
    (entry) => entry.name === "JOB_COMMAND"
  );
  assert.equal(jobCmd?.value, `cd /data/repos/homelab || exit 1\n${command}`);
});

it("exits 2 with the usage line on invalid arguments", () => {
  const result = invoke(["only-a-name"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr.trim(),
    "usage: new-job [--print] [--repo <owner/name>] <name> '<command>'"
  );
});
