import path from "node:path";

import { Process } from "@homelab/process/process";
import { Clock, Config, Duration, Effect } from "effect";
import { FileSystem } from "effect/FileSystem";

import type { CliOutcome, HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";
import { expectHostSuccess, HostExec } from "./host-exec.ts";
import { HttpProbe } from "./http-probe.ts";
import { runOnePasswordServiceAccount } from "./onepassword-sa.ts";
import type { SecretPrompt } from "./prompt.ts";
import { runRebuildCheck } from "./rebuild-check.ts";
import { POLICY_CHART_VERSION, TS_CHART_VERSION } from "./versions.ts";

const POD_TIMEOUT = "600s";
const PROXY_TIMEOUT = "480s";
const POD_TIMEOUT_MS = 660_000;
const PROXY_TIMEOUT_MS = 540_000;
const DEFAULT_KUBECTL_MS = 240_000;

export interface RecoveryDrillRequest {
  readonly fromEpochSecs?: number;
}

export const parseRecoveryDrillArgs = (
  args: readonly string[]
): Effect.Effect<RecoveryDrillRequest, HostOpsError> => {
  if (args.length === 0) {
    return Effect.succeed({});
  }
  if (
    args.length === 2 &&
    args[0] === "--from" &&
    args[1] !== undefined &&
    /^\d+$/u.test(args[1])
  ) {
    return Effect.succeed({ fromEpochSecs: Number(args[1]) });
  }
  return Effect.fail(
    hostOpsError("usage", "usage: recovery-drill [--from <unix-epoch>]")
  );
};

interface StageResult {
  readonly name: string;
  readonly seconds: number;
}

const runKubectlChecked = (
  args: readonly string[],
  cwd: string,
  timeoutMs = DEFAULT_KUBECTL_MS
) =>
  Effect.gen(function* runKubectlCheckedProgram() {
    const proc = yield* Process;
    const res = yield* proc
      .run({ args: [...args], command: "kubectl", cwd, timeoutMs })
      .pipe(
        Effect.mapError((error) =>
          hostOpsError(
            "process",
            `kubectl ${args[0] ?? ""} failed: ${error.message}`
          )
        )
      );
    if (res.exitCode !== 0) {
      return yield* hostOpsError(
        "process",
        `kubectl ${args.join(" ")} exited with code ${res.exitCode}${
          res.stderr.trim().length > 0 ? `: ${res.stderr.trim()}` : ""
        }`
      );
    }
    return res;
  });

const pollIngressHostname = (ingress: string, repoRoot: string) =>
  Effect.gen(function* pollIngressHostnameProgram() {
    const proc = yield* Process;
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const res = yield* proc
        .run({
          args: [
            "get",
            "ingress",
            ingress,
            "-n",
            "agents",
            "-o",
            "jsonpath={.status.loadBalancer.ingress[0].hostname}",
          ],
          command: "kubectl",
          cwd: repoRoot,
        })
        .pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "" })));
      const host = res.exitCode === 0 ? res.stdout.trim() : "";
      if (host.length > 0) {
        return host;
      }
      if (attempt >= 20) {
        return yield* hostOpsError(
          "check",
          `FAIL: ingress agents/${ingress} never got a tailnet hostname`
        );
      }
      yield* Effect.sleep(Duration.seconds(15));
    }
    return yield* hostOpsError(
      "check",
      `FAIL: ingress agents/${ingress} never got a tailnet hostname`
    );
  });

const waitForDeployerSuccess = (repoRoot: string) =>
  Effect.gen(function* waitForDeployerSuccessProgram() {
    const proc = yield* Process;
    for (let attempt = 1; attempt <= 48; attempt += 1) {
      const res = yield* proc
        .run({
          args: [
            "-n",
            "agents",
            "get",
            "cronjob",
            "deployer",
            "-o",
            "jsonpath={.status.lastSuccessfulTime}",
          ],
          command: "kubectl",
          cwd: repoRoot,
        })
        .pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "" })));
      if (res.exitCode === 0 && res.stdout.trim().length > 0) {
        return;
      }
      if (attempt >= 48) {
        return yield* hostOpsError(
          "check",
          "FAIL: deployer has not succeeded within 12 minutes: kubectl -n agents get pods -l app=deployer"
        );
      }
      yield* Effect.sleep(Duration.seconds(15));
    }
  });

export const runRecoveryDrill = (
  request: RecoveryDrillRequest,
  repoRoot: string
): Effect.Effect<
  CliOutcome,
  HostOpsError,
  Process | HostExec | HttpProbe | FileSystem | SecretPrompt
> =>
  Effect.gen(function* runRecoveryDrillProgram() {
    const hostExec = yield* HostExec;
    const fs = yield* FileSystem;
    const proc = yield* Process;
    const http = yield* HttpProbe;

    if (!(yield* hostExec.hasBinary("kubectl"))) {
      return yield* hostOpsError("preflight", "FAIL: kubectl not found");
    }
    if (!(yield* hostExec.hasBinary("helm"))) {
      return yield* hostOpsError("preflight", "FAIL: helm not found");
    }

    const hardenBundle = path.join(
      repoRoot,
      "deploy/image-policy/dist/harden-main.mjs"
    );
    const hasHardenBundle = yield* fs
      .exists(hardenBundle)
      .pipe(Effect.orElseSucceed(() => false));
    if (!hasHardenBundle) {
      return yield* hostOpsError(
        "preflight",
        "FAIL: Build image-policy launchers before the drill: bun install --frozen-lockfile && npm run build -w @homelab/image-policy"
      );
    }

    const kubeconfig = yield* Config.String("KUBECONFIG").pipe(
      Config.withDefault(""),
      Effect.orElseSucceed(() => "")
    );
    if (kubeconfig.length === 0) {
      return yield* hostOpsError(
        "preflight",
        "FAIL: Set KUBECONFIG to the intended cluster before a recovery drill"
      );
    }

    const nodesCheck = yield* proc
      .run({ args: ["get", "nodes"], command: "kubectl", cwd: repoRoot })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 1 })));
    if (nodesCheck.exitCode !== 0) {
      return yield* hostOpsError(
        "preflight",
        "FAIL: cluster unreachable — run bootstrap/bootstrap.sh server first, then export KUBECONFIG"
      );
    }

    const stdout: string[] = [];
    const stderr: string[] = [];
    const stages: StageResult[] = [];

    const runStage = <R>(
      name: string,
      body: Effect.Effect<void, HostOpsError, R>
    ): Effect.Effect<void, HostOpsError, R> =>
      Effect.gen(function* runStageProgram() {
        const startMs = yield* Clock.currentTimeMillis;
        stdout.push(`==> [${name}] start`);
        yield* body;
        const endMs = yield* Clock.currentTimeMillis;
        const elapsed = Math.max(0, Math.floor((endMs - startMs) / 1000));
        stages.push({ name, seconds: elapsed });
        stdout.push(`==> [${name}] done in ${elapsed}s`);
      });

    yield* runStage(
      "eso",
      Effect.gen(function* esoStage() {
        yield* runKubectlChecked(
          ["apply", "-f", "deploy/policies/base/priorityclasses.yaml"],
          repoRoot
        );
        yield* runKubectlChecked(
          ["apply", "--server-side", "-k", "deploy/eso/base"],
          repoRoot
        );
        yield* runKubectlChecked(
          [
            "wait",
            "--for=condition=Established",
            "crd/externalsecrets.external-secrets.io",
            "crd/clustersecretstores.external-secrets.io",
            "--timeout=180s",
          ],
          repoRoot
        );
        for (const deployment of [
          "external-secrets-webhook",
          "external-secrets-cert-controller",
          "external-secrets",
        ]) {
          yield* runKubectlChecked(
            [
              "-n",
              "external-secrets",
              "rollout",
              "status",
              `deploy/${deployment}`,
              `--timeout=${POD_TIMEOUT}`,
            ],
            repoRoot,
            POD_TIMEOUT_MS
          );
        }
      })
    );

    yield* runStage(
      "secrets",
      Effect.gen(function* secretsStage() {
        yield* runKubectlChecked(
          ["apply", "-k", "deploy/namespaces/base"],
          repoRoot
        );
        const saOutcome = yield* runOnePasswordServiceAccount([]);
        stdout.push(...saOutcome.stdout);
        stderr.push(...saOutcome.stderr);
      })
    );

    yield* runStage(
      "image-policy",
      Effect.gen(function* imagePolicyStage() {
        yield* hostExec
          .run({
            args: [
              "repo",
              "add",
              "sigstore",
              "https://sigstore.github.io/helm-charts",
            ],
            command: "helm",
            cwd: repoRoot,
          })
          .pipe(Effect.ignore);
        const helmVer = yield* hostExec
          .run({
            args: ["version", "--short"],
            command: "helm",
            cwd: repoRoot,
          })
          .pipe(Effect.flatMap((r) => expectHostSuccess(r, "helm version")));
        const helmArgs = [
          "upgrade",
          "--install",
          "policy-controller",
          "sigstore/policy-controller",
          ...(helmVer.stdout.trim().startsWith("v4.")
            ? ["--server-side=false"]
            : []),
          "--namespace",
          "cosign-system",
          "--create-namespace",
          "--version",
          POLICY_CHART_VERSION,
          "--values",
          "deploy/image-policy/values.yaml",
        ];
        yield* hostExec
          .run({ args: helmArgs, command: "helm", cwd: repoRoot })
          .pipe(
            Effect.flatMap((r) =>
              expectHostSuccess(r, "helm upgrade policy-controller")
            )
          );
        yield* runKubectlChecked(
          [
            "-n",
            "cosign-system",
            "patch",
            "deployment/policy-controller-webhook",
            "--type=merge",
            "--patch-file",
            "deploy/image-policy/webhook-spread.yaml",
          ],
          repoRoot,
          PROXY_TIMEOUT_MS
        );
        yield* hostExec
          .run({
            args: [hardenBundle, "--kubeconfig", kubeconfig],
            command: "node",
            cwd: repoRoot,
          })
          .pipe(
            Effect.flatMap((r) => expectHostSuccess(r, "image-policy harden"))
          );
        yield* runKubectlChecked(
          [
            "-n",
            "cosign-system",
            "rollout",
            "status",
            "deploy/policy-controller-webhook",
            `--timeout=${PROXY_TIMEOUT}`,
          ],
          repoRoot,
          PROXY_TIMEOUT_MS
        );
      })
    );

    yield* runStage(
      "cnpg",
      Effect.gen(function* cnpgStage() {
        yield* runKubectlChecked(
          ["apply", "--server-side", "-k", "deploy/cnpg/base"],
          repoRoot
        );
        yield* runKubectlChecked(
          [
            "wait",
            "--for=condition=Established",
            "crd/clusters.postgresql.cnpg.io",
            "--timeout=180s",
          ],
          repoRoot
        );
        yield* runKubectlChecked(
          [
            "-n",
            "cnpg-system",
            "rollout",
            "status",
            "deploy/cnpg-controller-manager",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
      })
    );

    yield* runStage(
      "barman-cloud",
      Effect.gen(function* barmanStage() {
        yield* runKubectlChecked(
          ["apply", "--server-side", "-k", "deploy/cert-manager/base"],
          repoRoot
        );
        for (const kind of [
          "validatingwebhookconfiguration",
          "mutatingwebhookconfiguration",
        ]) {
          yield* runKubectlChecked(
            [
              "wait",
              "--for=jsonpath={.webhooks[0].clientConfig.caBundle}",
              `${kind}/cert-manager-webhook`,
              "--timeout=180s",
            ],
            repoRoot
          );
        }
        yield* runKubectlChecked(
          [
            "-n",
            "cert-manager",
            "rollout",
            "status",
            "deploy/cert-manager-webhook",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
        yield* runKubectlChecked(
          ["apply", "--server-side", "-k", "deploy/plugin-barman-cloud/base"],
          repoRoot
        );
        yield* runKubectlChecked(
          [
            "wait",
            "--for=condition=Established",
            "crd/objectstores.barmancloud.cnpg.io",
            "--timeout=180s",
          ],
          repoRoot
        );
        yield* runKubectlChecked(
          [
            "-n",
            "cnpg-system",
            "rollout",
            "status",
            "deploy/barman-cloud",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
      })
    );

    yield* runStage(
      "workloads",
      Effect.gen(function* workloadsStage() {
        yield* runKubectlChecked(["apply", "-k", "clusters/home"], repoRoot);
        // The deployer keeps these Deployments too, so they must have their
        // secrets before its first pass can succeed.
        yield* runKubectlChecked(
          ["apply", "-k", "deploy/knowledge/base"],
          repoRoot
        );
        const ghToken = yield* proc
          .run({
            args: [
              "-n",
              "agents",
              "wait",
              "--for=condition=Ready",
              "externalsecret/github-token",
              "--timeout=120s",
            ],
            command: "kubectl",
            cwd: repoRoot,
            timeoutMs: 150_000,
          })
          .pipe(Effect.orElseSucceed(() => ({ exitCode: 1 })));
        if (ghToken.exitCode !== 0) {
          stderr.push(
            "WARN: github-token not synced yet (1Password item github-readonly present?)"
          );
        }
      })
    );

    yield* runStage(
      "operator",
      Effect.gen(function* operatorStage() {
        yield* hostExec
          .run({
            args: [
              "repo",
              "add",
              "tailscale",
              "https://pkgs.tailscale.com/helmcharts",
            ],
            command: "helm",
            cwd: repoRoot,
          })
          .pipe(Effect.ignore);
        yield* hostExec
          .run({
            args: [
              "upgrade",
              "--install",
              "tailscale-operator",
              "tailscale/tailscale-operator",
              "--namespace",
              "tailscale",
              "--create-namespace",
              "--version",
              TS_CHART_VERSION,
              "-f",
              "deploy/tailscale/values.yaml",
            ],
            command: "helm",
            cwd: repoRoot,
          })
          .pipe(
            Effect.flatMap((r) =>
              expectHostSuccess(r, "helm upgrade tailscale-operator")
            )
          );
        yield* runKubectlChecked(
          [
            "-n",
            "tailscale",
            "rollout",
            "status",
            "deploy/operator",
            `--timeout=${PROXY_TIMEOUT}`,
          ],
          repoRoot,
          PROXY_TIMEOUT_MS
        );
        yield* runKubectlChecked(
          [
            "apply",
            "-f",
            "deploy/tailscale/proxyclass.yaml",
            "-f",
            "deploy/tailscale/proxygroup.yaml",
          ],
          repoRoot
        );
        yield* runKubectlChecked(
          ["apply", "-k", "deploy/operator-policies/base"],
          repoRoot
        );
      })
    );

    yield* runStage(
      "pods",
      Effect.gen(function* podsStage() {
        yield* runKubectlChecked(
          [
            "-n",
            "agents",
            "rollout",
            "status",
            "statefulset/t3code",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
        yield* runKubectlChecked(
          [
            "-n",
            "agents",
            "rollout",
            "status",
            "statefulset/hermes",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
        yield* runKubectlChecked(
          [
            "-n",
            "agents",
            "rollout",
            "status",
            "deploy/console",
            `--timeout=${POD_TIMEOUT}`,
          ],
          repoRoot,
          POD_TIMEOUT_MS
        );
      })
    );

    yield* runStage(
      "https",
      Effect.gen(function* httpsStage() {
        for (const ingress of ["t3code-0", "console"] as const) {
          const host = yield* pollIngressHostname(ingress, repoRoot);
          const url = `https://${host}/`;
          const probe = yield* http.probeStatus(url, 30_000);
          if (probe.ok && probe.status >= 200 && probe.status < 400) {
            stdout.push(`${url} -> ${probe.status}`);
          } else {
            return yield* hostOpsError(
              "check",
              `FAIL: ${url} -> ${probe.status}`
            );
          }
        }
      })
    );

    yield* runStage("deployer", waitForDeployerSuccess(repoRoot));

    yield* runStage(
      "smoke",
      Effect.gen(function* smokeStage() {
        const smokeOutcome = yield* runRebuildCheck(
          "cluster",
          repoRoot,
          "core"
        );
        stdout.push(...smokeOutcome.stdout);
        stderr.push(...smokeOutcome.stderr);
        if (smokeOutcome.exitCode !== 0) {
          return yield* hostOpsError(
            "check",
            "FAIL: rebuild-check --phase cluster failed"
          );
        }
      })
    );

    let total = 0;
    for (const stage of stages) {
      total += stage.seconds;
      stdout.push(
        `${stage.name.padEnd(12)} ${String(stage.seconds).padStart(6)}s`
      );
    }
    stdout.push(
      `${"TOTAL".padEnd(12)} ${String(total).padStart(6)}s`,
      "",
      `RTO (cluster phase): ${total}s`
    );
    if (request.fromEpochSecs !== undefined) {
      const nowSecs = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      stdout.push(
        `RTO (from drill start): ${nowSecs - request.fromEpochSecs}s`
      );
    }
    stderr.push(
      'Record the run in docs/rebuild-runbook.md "Drill log", including every manual step.'
    );

    return { exitCode: 0, stderr, stdout };
  });
