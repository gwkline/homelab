import { readFileSync } from "node:fs";

import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { CommandResult, CommandSpec } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Clock, Effect, Layer } from "effect";

import { HttpProbe } from "../src/http-probe.ts";
import {
  extractApiEgressNodeIps,
  extractManifestDrift,
  extractRenderedKeys,
  filterOrphanKinds,
  parseRebuildArgs,
  parseUnownedLiveKeys,
} from "../src/rebuild-check-parse.ts";
import type { RebuildScope } from "../src/rebuild-check-parse.ts";
import { runRebuildCheck } from "../src/rebuild-check.ts";
import { K3S_VERSION } from "../src/versions.ts";
import {
  healthyNasSchedules,
  renderedNasSchedules,
} from "./nas-backup-fixture.ts";

describe("rebuild-check parsers", () => {
  it.effect("parses --phase flag", () =>
    Effect.gen(function* () {
      expect(yield* parseRebuildArgs([])).toEqual({
        phase: "all",
        scope: "full",
      });
      expect(yield* parseRebuildArgs(["--phase", "cluster"])).toEqual({
        phase: "cluster",
        scope: "full",
      });
      expect(yield* parseRebuildArgs(["--phase", "manual"])).toEqual({
        phase: "manual",
        scope: "full",
      });
      expect(yield* parseRebuildArgs(["--phase", "nodes"])).toEqual({
        phase: "nodes",
        scope: "full",
      });
      const bad = yield* Effect.exit(parseRebuildArgs(["--phase", "bogus"]));
      expect(bad._tag).toBe("Failure");
    })
  );

  it.effect("accepts scope alone or alongside phase in either order", () =>
    Effect.gen(function* () {
      expect(yield* parseRebuildArgs(["--scope", "core"])).toEqual({
        phase: "all",
        scope: "core",
      });
      expect(
        yield* parseRebuildArgs(["--phase", "cluster", "--scope", "core"])
      ).toEqual({
        phase: "cluster",
        scope: "core",
      });
      expect(
        yield* parseRebuildArgs(["--scope", "full", "--phase", "all"])
      ).toEqual({
        phase: "all",
        scope: "full",
      });
    })
  );

  it.effect("rejects invalid, missing and repeated scope values", () =>
    Effect.gen(function* () {
      for (const args of [
        ["--scope", "bogus"],
        ["--scope"],
        ["--scope", "full", "--scope", "core"],
      ]) {
        const error = yield* Effect.flip(parseRebuildArgs(args));
        expect(error.kind).toBe("usage");
        expect(error.message).toContain("[--scope full|core]");
      }
    })
  );

  it("extracts labeled API policy node IP CIDRs without the Service or other policies", () => {
    const yaml = [
      "kind: NetworkPolicy",
      "metadata:",
      "  name: agents-egress-kube-api",
      "  labels:",
      '    homelab.gwkline.io/kube-api-egress: "true"',
      "spec:",
      "  egress:",
      "    - to:",
      "        - ipBlock:",
      "            cidr: 10.43.0.1/32",
      "        - ipBlock:",
      "            cidr: 192.168.1.42/32",
      "        - ipBlock:",
      "            cidr: 192.168.1.43/32",
      "---",
      "metadata:",
      "  name: another-policy",
      "spec:",
      "  egress:",
      "    - to:",
      "        - ipBlock:",
      "            cidr: 192.168.1.44/32",
    ].join("\n");
    expect(extractApiEgressNodeIps(yaml)).toEqual([
      "192.168.1.42",
      "192.168.1.43",
    ]);
    expect(extractApiEgressNodeIps("")).toEqual([]);
  });

  it("filters image and generation lines from kubectl diff output", () => {
    const diff = [
      "--- a",
      "+++ b",
      "-   image: ghcr.io/gwkline/homelab/console:latest",
      "+   image: ghcr.io/gwkline/homelab/console@sha256:abc",
      "-   generation: 1",
      "+   generation: 2",
      "-   replicas: 1",
      "+   replicas: 2",
    ].join("\n");
    expect(extractManifestDrift(diff)).toEqual([
      "-   replicas: 1",
      "+   replicas: 2",
    ]);
  });

  it("extracts rendered keys and filters orphan kinds", () => {
    const yaml = [
      "kind: Deployment",
      "metadata:",
      "  name: console",
      "  namespace: agents",
      "---",
      "kind: Namespace",
      "metadata:",
      "  name: agents",
    ].join("\n");
    expect([...extractRenderedKeys(yaml)].toSorted()).toEqual([
      "Deployment/agents/console",
      "Namespace//agents",
    ]);
    expect(
      filterOrphanKinds("pods\ndeployments.apps\nevents\nconfigmaps\n")
    ).toBe("deployments.apps,configmaps");
    expect(
      parseUnownedLiveKeys(
        "Deployment/agents/console \nPod/agents/p1 ReplicaSet\n"
      )
    ).toEqual(["Deployment/agents/console"]);
  });
});

const nasKubectlResult = (
  joined: string,
  nowIso: string,
  jobsReadable: boolean
): CommandResult | null => {
  switch (joined) {
    case "kustomize deploy/nas-backup/base": {
      return {
        command: "kubectl",
        exitCode: 0,
        stderr: "",
        stdout: renderedNasSchedules,
      };
    }
    case "-n backup get cronjobs -o json": {
      return {
        command: "kubectl",
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({ items: healthyNasSchedules(nowIso) }),
      };
    }
    case "-n backup get jobs -o json": {
      return {
        command: "kubectl",
        exitCode: jobsReadable ? 0 : 1,
        stderr: jobsReadable ? "" : "fixture private error",
        stdout: jobsReadable ? '{"items":[]}' : "",
      };
    }
    default: {
      return joined.startsWith("kustomize")
        ? { command: "kubectl", exitCode: 0, stderr: "", stdout: "" }
        : null;
    }
  }
};

const emptyRoutes: {
  readonly items: readonly unknown[];
  readonly kind: string;
} = { items: [], kind: "List" };

const checkCluster = (
  phase: "all" | "cluster" | "manual",
  workloads = "Deployment/agents/console 1 1|\n",
  hostnames = "node1",
  externalSecrets = "ExternalSecret/agents/github-token True\n",
  nasJobsReadable = true,
  routes = emptyRoutes,
  scope: RebuildScope = "full"
) =>
  Effect.gen(function* checkClusterProgram() {
    const nowIso = new Date().toISOString();
    const nasNowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
    const kubectlFake = Layer.succeed(Process)(
      Process.of({
        run: (spec: CommandSpec): Effect.Effect<CommandResult> => {
          const joined = spec.args.join(" ");
          if (joined.includes("--raw=/readyz")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: "ok",
            });
          }
          if (joined.includes("labels.kubernetes")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: hostnames,
            });
          }
          if (joined.startsWith("get nodes")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: `node1 ${K3S_VERSION} ,Ready=True,MemoryPressure=False,\n`,
            });
          }
          if (joined === "kustomize clusters/home") {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout:
                'kind: NetworkPolicy\nmetadata:\n  name: agents-egress-kube-api\n  labels:\n    homelab.gwkline.io/kube-api-egress: "true"\nspec:\n  egress:\n    - to:\n        - ipBlock:\n            cidr: 10.43.0.1/32\n        - ipBlock:\n            cidr: 192.168.1.42/32\n        - ipBlock:\n            cidr: 192.168.1.43/32\n',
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
              stdout: JSON.stringify(routes),
            });
          }
          if (joined.includes("get endpointslices")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: "192.168.1.42 192.168.1.43",
            });
          }
          if (joined.startsWith("diff -k")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: "",
            });
          }
          const nas = nasKubectlResult(joined, nasNowIso, nasJobsReadable);
          if (nas) {
            return Effect.succeed(nas);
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
              stdout: workloads,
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
              stdout: externalSecrets,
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
          if (joined.includes("hermes-0")) {
            return Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: "1\n",
            });
          }
          return Effect.succeed({
            command: "kubectl",
            exitCode: 0,
            stderr: "",
            stdout: "",
          });
        },
      })
    );

    return yield* runRebuildCheck(phase, "/tmp", scope).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeFileSystem.layer,
          kubectlFake,
          Layer.succeed(HttpProbe)(
            HttpProbe.of({
              fetchText: () => Effect.succeed(""),
              probeStatus: () => Effect.succeed({ ok: true, status: 200 }),
            })
          )
        )
      )
    );
  });

describe("runRebuildCheck", () => {
  it.effect("passes on a healthy cluster in cluster+manual phases", () =>
    Effect.gen(function* () {
      const outcome = yield* checkCluster("all");

      expect(outcome.exitCode).toBe(0);
      expect(outcome.stdout).toContain(
        "  ok: no exact backend or retired UI selector findings"
      );
      expect(outcome.stdout.at(-1)).toBe("ALL CHECKS PASS (all)");
      expect(outcome.stdout.join("\n")).toContain(
        "ok: backup/nas-restore-drill independent restore evidence: last successful drill"
      );
    })
  );

  it.effect(
    "reports unknown restore evidence if the Job read failed, without reporting kubectl stderr",
    () =>
      Effect.gen(function* () {
        const outcome = yield* checkCluster(
          "cluster",
          undefined,
          undefined,
          undefined,
          false
        );
        const output = [...outcome.stdout, ...outcome.stderr].join("\n");
        expect(outcome.exitCode).toBe(1);
        expect(output).toContain("unknown (could not read live Jobs)");
        expect(output).toContain("independent restore evidence: unknown");
        expect(output).not.toContain("fixture private error");
      })
  );

  it.effect(
    "audits retired and protected routes in core scope without requiring NAS evidence",
    () =>
      Effect.gen(function* () {
        const names = [
          "grafana",
          "console",
          "t3code-0",
          "work-t3code-0",
          "knowledge",
        ];
        const cluster = yield* checkCluster(
          "cluster",
          undefined,
          undefined,
          undefined,
          false,
          {
            items: names.map((name) => ({
              kind: "Ingress",
              metadata: {
                name,
                namespace: name === "work-t3code-0" ? "work" : "agents",
              },
              spec: { defaultBackend: { service: { name } } },
            })),
            kind: "List",
          },
          "core"
        );
        for (const name of names) {
          const ns = name === "work-t3code-0" ? "work" : "agents";
          expect(cluster.stdout.join("\n")).toContain(
            `WARN: missing_backend: Ingress/${ns}/${name} defaultBackend -> Service/${ns}/${name}`
          );
        }
        expect(cluster.stdout.join("\n")).toContain(
          "NAS backup and restore evidence not observed in core rebuild"
        );
        expect(cluster.stdout.join("\n")).not.toContain(
          "could not read live Jobs"
        );
        expect(cluster.exitCode).toBe(0);
      })
  );

  it.effect(
    "does not report a clean audit when live route inventory is invalid",
    () =>
      Effect.gen(function* () {
        const cluster = yield* checkCluster(
          "cluster",
          undefined,
          undefined,
          undefined,
          undefined,
          {
            items: [],
            kind: "Status",
          }
        );
        expect(cluster.stdout).toContain(
          "  WARN: unknown: cannot parse live route inventory"
        );
      })
  );

  const awaiting = [
    "StatefulSet/agents/t3code-desktop 1 |gkline-desktop",
    "Deployment/email-agent/email-classifier 1 |",
    "",
  ].join("\n");

  it.effect("defers workloads waiting on a human to the manual phase", () =>
    Effect.gen(function* () {
      const cluster = yield* checkCluster("cluster", awaiting);
      expect(cluster.exitCode).toBe(0);

      for (const phase of ["manual", "all"] as const) {
        const outcome = yield* checkCluster(phase, awaiting);
        const output = [...outcome.stdout, ...outcome.stderr].join("\n");
        expect(outcome.exitCode).toBe(1);
        expect(output).toContain("node gkline-desktop has not joined");
        expect(output).toContain("needs its model");
      }
    })
  );

  it.effect("fails a pinned workload whose node has joined", () =>
    Effect.gen(function* () {
      const outcome = yield* checkCluster(
        "cluster",
        awaiting.split("\n")[0],
        "node1 gkline-desktop"
      );
      expect(outcome.exitCode).toBe(1);
    })
  );

  it.effect("fails an unready pinned workload after its node joins", () =>
    Effect.gen(function* () {
      const outcome = yield* checkCluster(
        "manual",
        awaiting.split("\n")[0],
        "node1 gkline-desktop"
      );
      expect(outcome.exitCode).toBe(1);
    })
  );

  it.effect("fails any other workload that is not ready", () =>
    Effect.gen(function* () {
      const outcome = yield* checkCluster(
        "cluster",
        "Deployment/agents/console 1 |\n"
      );
      expect(outcome.exitCode).toBe(1);
    })
  );

  it.effect("only warns about the optional search token", () =>
    Effect.gen(function* () {
      for (const [name, exitCode] of [
        ["knowledge-search-token", 0],
        ["knowledge-api-token", 1],
      ] as const) {
        const outcome = yield* checkCluster(
          "cluster",
          undefined,
          undefined,
          `ExternalSecret/agents/${name} False\n`
        );
        expect(outcome.exitCode).toBe(exitCode);
      }
    })
  );
});

const runNodesPhase = (nodes: string) => {
  const calls: string[] = [];
  const kubectlFake = Layer.succeed(Process)(
    Process.of({
      run: (spec: CommandSpec): Effect.Effect<CommandResult> => {
        const joined = spec.args.join(" ");
        calls.push(joined);
        return Effect.succeed({
          command: "kubectl",
          exitCode: 0,
          stderr: "",
          stdout: joined.startsWith("get nodes") ? nodes : "ok",
        });
      },
    })
  );
  const httpFake = Layer.succeed(HttpProbe)(
    HttpProbe.of({
      fetchText: () => Effect.succeed(""),
      probeStatus: () => Effect.succeed({ ok: true, status: 200 }),
    })
  );
  return runRebuildCheck("nodes", "/repo").pipe(
    Effect.map((outcome) => ({ calls, outcome })),
    Effect.provide(Layer.mergeAll(kubectlFake, httpFake, NodeFileSystem.layer))
  );
};

describe("k3s drift (--phase nodes)", () => {
  it.effect("passes on the pinned version and runs no other checks", () =>
    Effect.gen(function* () {
      const { calls, outcome } = yield* runNodesPhase(
        `node1 ${K3S_VERSION} ,Ready=True,\n`
      );
      expect(outcome.exitCode).toBe(0);
      expect(calls).toHaveLength(2);
    })
  );

  it.effect("fails when any one node runs another version", () =>
    Effect.gen(function* () {
      const { outcome } = yield* runNodesPhase(
        `node1 ${K3S_VERSION} ,Ready=True,\nnode2 v1.0.0+k3s1 ,Ready=True,\n`
      );
      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout.join("\n")).toContain(
        `FAIL: node node2 kubelet v1.0.0+k3s1, pinned ${K3S_VERSION}`
      );
    })
  );

  it.effect("fails rather than passing when no nodes are listed", () =>
    Effect.gen(function* () {
      const { outcome } = yield* runNodesPhase("");
      expect(outcome.exitCode).toBe(1);
    })
  );
});

describe("k3s version policy", () => {
  it("states the pinned version and its minor", () => {
    const doc = readFileSync(
      new URL("../../../docs/k3s-upgrade-runbook.md", import.meta.url),
      "utf-8"
    );
    const value = (item: string) =>
      new RegExp(`^\\| ${item} +\\| \`(?<value>[^\`]+)\` +\\|$`, "mu").exec(doc)
        ?.groups?.value;
    expect(value("Pinned version")).toBe(K3S_VERSION);
    expect(value("Tracked minor")).toBe(
      /^v(?<minor>\d+\.\d+)\./u.exec(K3S_VERSION)?.groups?.minor
    );
  });
});
