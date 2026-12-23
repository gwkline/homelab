import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import type { CommandSpec } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Console, Deferred, Effect, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";

import type { SmokeToolService } from "./manifest-smoke.ts";
import { runManifestSmoke, SmokeTools } from "./manifest-smoke.ts";

const productionNode = /^ {2}ip: *(?<ip>.*)$/mu.exec(
  readFileSync(
    new URL("../../clusters/home/node/node.yaml", import.meta.url),
    "utf-8"
  )
)?.groups?.ip;
assert.ok(productionNode);
const yaml = [
  "kind: NetworkPolicy",
  "spec:",
  "  ipBlock:",
  `    cidr: ${productionNode}/32`,
  "",
].join("\n");

const kindOk = { exitCode: 0, stdout: "" };

const fixture = ({
  canaryAccountExists = false,
  kind = () => Effect.succeed(kindOk),
  probeCode = 0,
  endpointCode = 0,
}: {
  canaryAccountExists?: boolean;
  kind?: SmokeToolService["kind"];
  probeCode?: number;
  endpointCode?: number;
} = {}) => {
  const kubeCalls: CommandSpec[] = [];
  const kindCalls: {
    args: readonly string[];
    kubeconfig: string | undefined;
  }[] = [];
  const layers = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(SmokeTools, {
      hasExecutable: () => Effect.succeed(true),
      kind: (args, kubeconfig) =>
        Effect.suspend(() => {
          kindCalls.push({ args, kubeconfig });
          return kind(args, kubeconfig);
        }),
    }),
    Layer.succeed(Process, {
      run: (spec) =>
        Effect.sync(() => {
          kubeCalls.push(spec);
          const [action, target, third] = spec.args;
          let stdout = "";
          let exitCode = 0;
          if (action === "kustomize") {
            stdout =
              target === "clusters/home/base"
                ? yaml
                : "kind: CustomResourceDefinition\n";
          } else if (target === "namespace" && third === "kube-system") {
            exitCode = probeCode;
          } else if (target === "--raw" && third === "/version") {
            stdout = '{"gitVersion":"v1.36.4"}';
          } else if (target === "endpointslices") {
            stdout = "172.18.0.2";
            exitCode = endpointCode;
          } else if (target === "service" && third === "kubernetes") {
            stdout = "10.96.0.1";
          } else if (target === "roles") {
            stdout = "ROLE\tsandbox\treader\n";
          } else if (target === "serviceaccounts") {
            stdout = canaryAccountExists
              ? "SA\tsandbox\tcanary\n"
              : "SA\tunmanaged\tcanary\n";
          } else if (target === "rolebindings") {
            stdout = [
              "BIND\tunmanaged\tRole\tmissing\tignored",
              "SUBJ\tServiceAccount\tignored\tagents",
              "BIND\tsandbox\tRole\treader\tchecked",
              "SUBJ\tServiceAccount\tcanary\t",
              "",
            ].join("\n");
          }
          return { command: spec.command, exitCode, stderr: "", stdout };
        }),
    })
  );
  return { kindCalls, kubeCalls, layers };
};

test("reuse fails at the kube-system namespace probe and never creates or deletes Kind", () =>
  Effect.runPromise(
    Effect.gen(function* checkReuse() {
      const { kindCalls, kubeCalls, layers } = fixture({ probeCode: 7 });
      const result = yield* runManifestSmoke({ SMOKE_REUSE: "1" }).pipe(
        Effect.provide(layers),
        Effect.result
      );
      assert.equal(result._tag, "Failure");
      assert.match(String(result.failure), /cannot reach a cluster/u);
      assert.deepEqual(kubeCalls[0]?.args, ["get", "namespace", "kube-system"]);
      assert.ok(kubeCalls.every(({ env }) => env?.KUBECONFIG === undefined));
      assert.ok(kubeCalls.some(({ args }) => args[1] === "events"));
      assert.ok(!kubeCalls.some(({ args }) => args[0] === "kustomize"));
      assert.deepEqual(kindCalls, []);
    })
  ));

test("managed bindings default their subject namespace; unrelated bindings are ignored", () =>
  Effect.runPromise(
    Effect.gen(function* checkBindingNamespace() {
      const lines: unknown[] = [];
      const { kindCalls, kubeCalls, layers } = fixture({
        kind: () => Effect.succeed({ exitCode: 0, stdout: "manifest-smoke\n" }),
      });
      const result = yield* runManifestSmoke({}).pipe(
        Effect.provide(layers),
        Effect.provideService(Console.Console, {
          ...console,
          log: (line) => lines.push(line),
        }),
        Effect.result
      );
      assert.equal(result._tag, "Failure");
      assert.match(String(result.failure), /RBAC integrity check failed/u);
      assert.deepEqual(
        lines.map(String).filter((line) => /BROKEN|MISSING/u.test(line)),
        [
          "  MISSING SA: binding sandbox/checked binds ServiceAccount sandbox/canary which does not exist",
        ]
      );
      assert.deepEqual(kindCalls, [
        { args: ["get", "clusters"], kubeconfig: undefined },
      ]);
      assert.ok(kubeCalls.every(({ env }) => env?.KUBECONFIG === undefined));
      assert.ok(!kubeCalls.some(({ args }) => args[0] === "auth"));
    })
  ));

test("submits the canary after the RBAC census and before the permission probes", () =>
  Effect.runPromise(
    Effect.gen(function* checkCanaryOrder() {
      const { kubeCalls, layers } = fixture({ canaryAccountExists: true });
      const result = yield* runManifestSmoke({ SMOKE_REUSE: "1" }).pipe(
        Effect.provide(layers),
        Effect.result
      );
      assert.equal(result._tag, "Failure");
      assert.match(String(result.failure), /permission probes failed/u);

      const census = kubeCalls.findIndex(
        ({ args }) => args[1] === "clusterrolebindings"
      );
      const apply = kubeCalls.findIndex(
        ({ args, stdin }) =>
          args[0] === "apply" && stdin?.includes("name: manifest-smoke-canary")
      );
      const probe = kubeCalls.findIndex(({ args }) => args[0] === "auth");
      assert.ok(census !== -1 && census < apply && apply < probe);
    })
  ));

test("a stuck Kind delete does not mask the smoke exit code or leak the temporary directory", () =>
  Effect.runPromise(
    Effect.gen(function* checkCleanup() {
      const deleting = yield* Deferred.make<boolean>();
      let deletes = 0;
      const { kindCalls, kubeCalls, layers } = fixture({
        endpointCode: 7,
        kind: (args) => {
          if (args[0] === "delete") {
            deletes += 1;
          }
          if (args[0] === "delete" && deletes === 2) {
            return Deferred.succeed(deleting, true).pipe(
              Effect.andThen(Effect.never)
            );
          }
          return Effect.succeed(kindOk);
        },
      });
      const fiber = yield* runManifestSmoke({}).pipe(
        Effect.provide(layers),
        Effect.result,
        Effect.forkChild
      );
      yield* Deferred.await(deleting);
      yield* TestClock.adjust("30 seconds");
      const result = yield* Fiber.join(fiber);
      assert.equal(result._tag, "Failure");
      assert.ok("code" in result.failure);
      assert.equal(result.failure.code, 7);
      assert.deepEqual(
        kindCalls.map(({ args }) => args[0]),
        ["get", "delete", "create", "delete"]
      );

      const kubeconfig = kindCalls.at(-1)?.kubeconfig;
      assert.ok(kubeconfig);
      assert.ok(
        kubeCalls.some(
          ({ args, env }) =>
            args[1] === "events" && env?.KUBECONFIG === kubeconfig
        )
      );
      const fs = yield* FileSystem.FileSystem;
      assert.equal(yield* fs.exists(path.dirname(kubeconfig)), false);
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, TestClock.layer())))
  ));
