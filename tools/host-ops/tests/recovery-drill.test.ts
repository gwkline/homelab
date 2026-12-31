import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { CommandResult, CommandSpec } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { ConfigProvider, Effect, Layer } from "effect";

import type { HostCommandResult, HostCommandSpec } from "../src/host-exec.ts";
import { HostExec } from "../src/host-exec.ts";
import { HttpProbe } from "../src/http-probe.ts";
import { SecretPrompt } from "../src/prompt.ts";
import {
  parseRecoveryDrillArgs,
  runRecoveryDrill,
} from "../src/recovery-drill.ts";
import { K3S_VERSION } from "../src/versions.ts";

describe("recovery-drill", () => {
  it.effect("parses --from argument", () =>
    Effect.gen(function* () {
      expect(yield* parseRecoveryDrillArgs([])).toEqual({});
      expect(yield* parseRecoveryDrillArgs(["--from", "1700000000"])).toEqual({
        fromEpochSecs: 1_700_000_000,
      });
      const bad = yield* Effect.exit(parseRecoveryDrillArgs(["--from", "abc"]));
      expect(bad._tag).toBe("Failure");
    })
  );

  it.effect("fails preflight when KUBECONFIG is unset", () =>
    Effect.gen(function* () {
      const repoRoot = mkdtempSync(path.join(os.tmpdir(), "recovery-drill-"));
      try {
        const hardenDir = path.join(repoRoot, "deploy/image-policy/dist");
        mkdirSync(hardenDir, { recursive: true });
        writeFileSync(path.join(hardenDir, "harden-main.mjs"), "");
        const err = yield* runRecoveryDrill({}, repoRoot).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeFileSystem.layer,
              Layer.succeed(Process)(
                Process.of({
                  run: () =>
                    Effect.succeed({
                      command: "kubectl",
                      exitCode: 0,
                      stderr: "",
                      stdout: "",
                    }),
                })
              ),
              Layer.succeed(HostExec)(
                HostExec.of({
                  hasBinary: () => Effect.succeed(true),
                  run: (spec) =>
                    Effect.succeed({
                      command: spec.command,
                      exitCode: 0,
                      stderr: "",
                      stdout: "",
                    }),
                })
              ),
              Layer.succeed(HttpProbe)(
                HttpProbe.of({
                  fetchText: () => Effect.succeed(""),
                  probeStatus: () => Effect.succeed({ ok: true, status: 200 }),
                })
              ),
              Layer.succeed(SecretPrompt)(
                SecretPrompt.of({ readSecret: () => Effect.succeed("") })
              ),
              Layer.succeed(ConfigProvider.ConfigProvider)(
                ConfigProvider.fromEnv({ env: {} })
              )
            )
          ),
          Effect.flip
        );
        expect(err.kind).toBe("preflight");
        expect(err.message).toContain("KUBECONFIG");
      } finally {
        rmSync(repoRoot, { force: true, recursive: true });
      }
    })
  );

  it.effect(
    "runs all recovery stages and passes Helm v4 --server-side=false",
    () =>
      Effect.gen(function* () {
        const nowIso = new Date().toISOString();
        const hostCalls: HostCommandSpec[] = [];
        const kubectlCalls: string[] = [];

        const kubectlFake = Layer.succeed(Process)(
          Process.of({
            run: (spec: CommandSpec): Effect.Effect<CommandResult> => {
              const joined = spec.args.join(" ");
              kubectlCalls.push(joined);
              if (joined.startsWith("get nodes -o")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: `node1 ${K3S_VERSION} ,Ready=True,\n`,
                });
              }
              if (joined === "kustomize clusters/home") {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout:
                    'kind: NetworkPolicy\nmetadata:\n  name: agents-egress-kube-api\n  labels:\n    homelab.gwkline.io/kube-api-egress: "true"\nspec:\n  egress:\n    - to:\n        - ipBlock:\n            cidr: 10.43.0.1/32\n        - ipBlock:\n            cidr: 192.168.1.42/32\n',
                });
              }
              if (
                joined ===
                "get ingresses,services,pods,endpointslices,statefulsets -A -o json"
              ) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: '{"kind":"List","items":[]}',
                });
              }
              if (joined.includes("get endpointslices")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "192.168.1.42",
                });
              }
              if (joined.startsWith("api-resources")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "deployments.apps\n",
                });
              }
              if (joined.startsWith("get deployments,statefulsets -A")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "Deployment/agents/console 1 1\n",
                });
              }
              if (joined.includes("policy-controller-webhook")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "True",
                });
              }
              if (joined.includes("clustersecretstores")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "ClusterSecretStore//onepassword True\n",
                });
              }
              if (joined.includes("externalsecrets")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "ExternalSecret/agents/github-token True\n",
                });
              }
              if (joined.includes("pg-primary")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "Cluster in healthy state|1|1",
                });
              }
              if (joined.includes("cronjob deployer")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: nowIso,
                });
              }
              if (
                joined.startsWith("get ingress ") &&
                joined.includes("hostname")
              ) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "app.example.ts.net",
                });
              }
              if (joined.includes("PROXY_TAGS")) {
                return Effect.succeed({
                  command: "kubectl",
                  exitCode: 0,
                  stderr: "",
                  stdout: "tag:k8s-operator",
                });
              }
              return Effect.succeed({
                command: "kubectl",
                exitCode: 0,
                stderr: "",
                stdout: "ok",
              });
            },
          })
        );

        const hostFake = Layer.succeed(HostExec)(
          HostExec.of({
            hasBinary: () => Effect.succeed(true),
            run: (spec: HostCommandSpec): Effect.Effect<HostCommandResult> => {
              hostCalls.push(spec);
              if (spec.command === "helm" && spec.args[0] === "version") {
                return Effect.succeed({
                  command: "helm",
                  exitCode: 0,
                  stderr: "",
                  stdout: "v4.0.1+g123456\n",
                });
              }
              return Effect.succeed({
                command: spec.command,
                exitCode: 0,
                stderr: "",
                stdout: "",
              });
            },
          })
        );

        const repoRoot = mkdtempSync(path.join(os.tmpdir(), "recovery-drill-"));
        try {
          const hardenDir = path.join(repoRoot, "deploy/image-policy/dist");
          mkdirSync(hardenDir, { recursive: true });
          writeFileSync(path.join(hardenDir, "harden-main.mjs"), "");

          const outcome = yield* runRecoveryDrill(
            { fromEpochSecs: Math.floor(Date.now() / 1000) - 60 },
            repoRoot
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                NodeFileSystem.layer,
                kubectlFake,
                hostFake,
                Layer.succeed(HttpProbe)(
                  HttpProbe.of({
                    fetchText: () => Effect.succeed(""),
                    probeStatus: () =>
                      Effect.succeed({ ok: true, status: 200 }),
                  })
                ),
                Layer.succeed(SecretPrompt)(
                  SecretPrompt.of({ readSecret: () => Effect.succeed("") })
                ),
                Layer.succeed(ConfigProvider.ConfigProvider)(
                  ConfigProvider.fromEnv({
                    env: {
                      KUBECONFIG: "/tmp/kubeconfig",
                      OP_SERVICE_ACCOUNT_TOKEN: "ops_test_token",
                    },
                  })
                )
              )
            )
          );

          expect(outcome.exitCode).toBe(0);
          expect(outcome.stdout.join("\n")).toContain(
            "NAS backup and restore evidence not observed in core rebuild"
          );
          expect(kubectlCalls).not.toContain("-n backup get cronjobs -o json");
          const certManager = kubectlCalls.indexOf(
            "apply --server-side -k deploy/cert-manager/base"
          );
          const barmanCloud = kubectlCalls.indexOf(
            "apply --server-side -k deploy/plugin-barman-cloud/base"
          );
          expect(certManager).toBeGreaterThan(
            kubectlCalls.indexOf("apply --server-side -k deploy/cnpg/base")
          );
          expect(barmanCloud).toBeGreaterThan(certManager);
          expect(
            kubectlCalls.indexOf("apply -k clusters/home")
          ).toBeGreaterThan(barmanCloud);
          expect(
            kubectlCalls.indexOf("apply -k deploy/knowledge/base")
          ).toBeGreaterThan(kubectlCalls.indexOf("apply -k clusters/home"));
          const policyUpgrade = hostCalls.find(
            (c) => c.command === "helm" && c.args.includes("policy-controller")
          );
          expect(policyUpgrade?.args).toContain("--server-side=false");
          expect(
            hostCalls.some(
              (c) =>
                c.command === "node" &&
                c.args[0] === path.join(hardenDir, "harden-main.mjs")
            )
          ).toBe(true);
          expect(
            outcome.stdout.some((line) =>
              line.startsWith("RTO (cluster phase):")
            )
          ).toBe(true);
          expect(
            outcome.stdout.some((line) =>
              line.startsWith("RTO (from drill start):")
            )
          ).toBe(true);
        } finally {
          rmSync(repoRoot, { force: true, recursive: true });
        }
      })
  );
});
