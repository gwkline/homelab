import { readFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { assert, it } from "vitest";

import { DEFAULT_REPO, decodeArgs } from "../src/args.ts";
import { OPS_IMAGE, jobCommand } from "../src/manifest.ts";

// No test file existed for scripts/new-job.sh, so these assertions pin the
// argument surface, defaults and manifest rules the port implements. They read
// the old script itself, not a copy, so a later change to the script the port
// did not follow fails here.
const oldSource = readFileSync(
  path.join(import.meta.dirname, "../../../scripts/new-job.sh"),
  "utf-8"
);

it("the old script still defaults to this repo and clones into /data/repos", () => {
  assert.include(oldSource, "REPO=gwkline/homelab");
  assert.include(oldSource, 'REPO_DIR="/data/repos/${REPO#*/}"');
  assert.include(oldSource, "cd ${REPO_DIR} || exit 1");

  assert.equal(DEFAULT_REPO, "gwkline/homelab");
  assert.equal(
    jobCommand(DEFAULT_REPO, "echo hello"),
    "cd /data/repos/homelab || exit 1\necho hello"
  );
});

it("the old script still requires a name and a command and exits 2 on usage", () => {
  assert.include(
    oldSource,
    "usage: $0 [--print] [--repo <owner/name>] <name> '<command>'"
  );
  assert.include(oldSource, "[ $# -ge 2 ] || usage");
  assert.include(oldSource, "exit 2");

  const result = Effect.runSync(Effect.result(decodeArgs(["only-a-name"])));
  assert.isTrue(result._tag === "Failure");
  if (result._tag === "Failure") {
    assert.equal(result.failure.kind, "usage");
  }
});

it("the old script still writes the same restricted Job skeleton", () => {
  for (const line of [
    "apiVersion: batch/v1",
    "kind: Job",
    "namespace: sandbox",
    "app.kubernetes.io/part-of: homelab",
    "app: new-job",
    "backoffLimit: 1",
    "ttlSecondsAfterFinished: 86400",
    "terminationGracePeriodSeconds: 120",
    "automountServiceAccountToken: false",
    "restartPolicy: Never",
    "type: RuntimeDefault",
    "image: ghcr.io/gwkline/homelab/ops:latest",
    "runAsNonRoot: true",
    "runAsUser: 1000",
    "allowPrivilegeEscalation: false",
    'drop: ["ALL"]',
    'cpu: "500m"',
    "memory: 1Gi",
    "memory: 4Gi",
    "sizeLimit: 5Gi",
    "secretName: github-token",
    "optional: true",
  ]) {
    assert.include(oldSource, line);
  }
  assert.equal(OPS_IMAGE, "ghcr.io/gwkline/homelab/ops:latest");
});

it("the old script still supplies the token as a file and the clone list", () => {
  for (const name of [
    "GITHUB_TOKEN_FILE",
    "WORKSPACE_REPOS",
    "JOB_COMMAND",
    "HOME",
  ]) {
    assert.include(oldSource, `name: ${name}`);
  }
  assert.include(oldSource, "mountPath: /secrets");
  assert.include(oldSource, "value: /secrets/token");
});

it("the old script still prints with --print and applies otherwise", () => {
  assert.include(oldSource, 'if [ "$PRINT" = 1 ]; then');
  assert.include(oldSource, "kubectl apply -f -");
  assert.include(
    oldSource,
    "==> job '${NAME}' created. logs: kubectl logs job/${NAME} -n sandbox -f"
  );
});
