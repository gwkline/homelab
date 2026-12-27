import type { CommandResult } from "@homelab/process/command";
import {
  ProcessDown,
  makeProcessFake,
  makeProcessScript,
} from "@homelab/process/fake";
import { Effect, Result } from "effect";
import { assert, it } from "vitest";
import { parse } from "yaml";

import type { NewJobRequest } from "../src/args.ts";
import type { NewJobError } from "../src/errors.ts";
import { runNewJob } from "../src/run.ts";

const request = (print: boolean): NewJobRequest => ({
  command: "echo hello",
  name: "smoke-test",
  print,
  repo: "gwkline/homelab",
});

const kubectlResult = (exitCode: number): CommandResult => ({
  command: "kubectl",
  exitCode,
  stderr: "",
  stdout: "",
});

it("--print renders the manifest and never runs kubectl", () => {
  const script = makeProcessScript();
  const outcome = Effect.runSync(
    runNewJob(request(true)).pipe(Effect.provide(makeProcessFake(script)))
  );
  assert.equal(outcome.exitCode, 0);
  assert.isEmpty(script.calls);
  const manifest: unknown = parse(outcome.stdout.join("\n"));
  assert.deepEqual(manifest, {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      labels: { "app.kubernetes.io/part-of": "homelab", app: "new-job" },
      name: "smoke-test",
      namespace: "sandbox",
    },
    spec: {
      backoffLimit: 1,
      template: {
        metadata: { labels: { app: "new-job" } },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              env: [
                { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
                {
                  name: "WORKSPACE_REPOS",
                  value: "https://github.com/gwkline/homelab.git",
                },
                {
                  name: "JOB_COMMAND",
                  value: "cd /data/repos/homelab || exit 1\necho hello",
                },
                { name: "HOME", value: "/tmp" },
              ],
              image:
                "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7",
              name: "job",
              resources: {
                limits: { cpu: "4", memory: "4Gi" },
                requests: { cpu: "500m", memory: "1Gi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                runAsNonRoot: true,
                runAsUser: 1000,
              },
              volumeMounts: [
                { mountPath: "/data", name: "data" },
                { mountPath: "/secrets", name: "github-token", readOnly: true },
              ],
            },
          ],
          restartPolicy: "Never",
          securityContext: { seccompProfile: { type: "RuntimeDefault" } },
          terminationGracePeriodSeconds: 120,
          volumes: [
            { emptyDir: { sizeLimit: "5Gi" }, name: "data" },
            {
              name: "github-token",
              secret: { optional: true, secretName: "github-token" },
            },
          ],
        },
      },
      ttlSecondsAfterFinished: 86_400,
    },
  });
});

it("applies the manifest to kubectl on stdin and points at the logs", () => {
  const script = makeProcessScript();
  script.results.push(kubectlResult(0));
  const outcome = Effect.runSync(
    runNewJob(request(false)).pipe(Effect.provide(makeProcessFake(script)))
  );
  assert.equal(outcome.exitCode, 0);
  assert.equal(script.calls.length, 1);
  const [call] = script.calls;
  assert.equal(call?.command, "kubectl");
  assert.deepEqual(call?.args, ["apply", "-f", "-"]);
  assert.include(call?.stdin ?? "", "kind: Job");
  assert.include(call?.stdin ?? "", "name: smoke-test");
  assert.deepEqual(outcome.stdout, [
    "==> job 'smoke-test' created. logs: kubectl logs job/smoke-test -n sandbox -f",
  ]);
});

it("turns a refused apply into an apply error", () => {
  const script = makeProcessScript();
  script.results.push(kubectlResult(1));
  const result = Effect.runSync(
    Effect.result(
      runNewJob(request(false)).pipe(Effect.provide(makeProcessFake(script)))
    )
  );
  if (Result.isSuccess(result)) {
    assert.fail("expected the apply to fail");
  }
  const error: NewJobError = result.failure;
  assert.equal(error.kind, "apply");
  assert.include(error.message, "code 1");
});

it("turns an unreachable kubectl into an apply error", () => {
  const result = Effect.runSync(
    Effect.result(runNewJob(request(false)).pipe(Effect.provide(ProcessDown)))
  );
  if (Result.isSuccess(result)) {
    assert.fail("expected the apply to fail");
  }
  assert.equal(result.failure.kind, "apply");
});
