import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Layer, Runtime } from "effect";
import { FetchHttpClient } from "effect/http";

import { checkCanI, checkConsoleRbac } from "./can-i.ts";
import { consoleKubectl, Kubectl } from "./command.ts";
import { withDisposableContext } from "./kind.ts";
import { runSmoke } from "./main.ts";
import { fail } from "./smoke-error.ts";

const env = { KUBECONFIG: "/fixture/disposable-config" };
const result = (stdout = "", exitCode = 0, stderr = "") => ({
  exitCode,
  stderr,
  stdout,
});
const context = result("kind-console-runtime-e2e\n");
const loopback = result("https://127.0.0.1:6443");

interface KubectlScript {
  readonly calls: { args: readonly string[]; env: Record<string, string> }[];
  readonly results: ReturnType<typeof result>[];
}

const makeProcessScript = (): KubectlScript => ({
  calls: [],
  results: [],
});

const makeProcessFake = (script: KubectlScript) =>
  Layer.succeed(Kubectl)(
    Kubectl.of({
      run: (args, configEnv) =>
        Effect.suspend(() => {
          script.calls.push({ args, env: configEnv });
          const next = script.results.shift();
          return next === undefined
            ? fail("unexpected kubectl call")
            : Effect.succeed(next);
        }),
    })
  );

it.effect("refuses without opting in before calling kubectl", () =>
  Effect.gen(function* () {
    const script = makeProcessScript();
    const failure = yield* runSmoke.pipe(
      Effect.provide([
        makeProcessFake(script),
        NodeServices.layer,
        FetchHttpClient.layer,
      ]),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          KUBECONFIG: "/fixture/personal-config",
        })
      ),
      Effect.flip
    );
    expect(failure.message).toContain("set CONSOLE_E2E_DISPOSABLE=1");
    expect(Runtime.getErrorExitCode(failure)).toBe(1);
    expect(script.calls).toEqual([]);
  })
);

const refused = [
  { reads: [result("production\n")], reason: "not kind-console-runtime-e2e" },
  {
    reads: [result(context.stdout, 1)],
    reason: "not kind-console-runtime-e2e",
  },
  {
    reads: [context, result("https://production:6443")],
    reason: "not loopback",
  },
  {
    reads: [context, loopback, result("namespace/agents\n")],
    reason: "namespace agents already exists",
  },
  {
    reads: [context, loopback, result(), result("namespace/sandbox\n")],
    reason: "namespace sandbox already exists",
  },
  {
    reads: [context, loopback, result("", 1, "Forbidden\n")],
    reason: "cannot check whether namespace agents already exists",
  },
  {
    reads: [
      context,
      loopback,
      result(),
      result(),
      result("clusterrole.rbac.authorization.k8s.io/console-logs\n"),
    ],
    reason: "clusterrole/console-logs already exists",
  },
];

it.effect.each(refused)(
  "refuses before any writes: $reason",
  ({ reads, reason }) =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      script.results.push(...reads);
      const failure = yield* withDisposableContext(
        env,
        consoleKubectl(env)(["create", "namespace", "agents"])
      ).pipe(Effect.provide(makeProcessFake(script)), Effect.flip);
      expect(failure.message).toContain(reason);
      expect(Runtime.getErrorExitCode(failure)).toBe(1);
      expect(script.calls.map(({ args }) => args[0])).toEqual(
        ["config", "config", "get", "get", "get"].slice(0, reads.length)
      );
      expect(script.calls.map((call) => call.env)).toEqual(
        reads.map(() => env)
      );
    })
);

it.effect(
  "allows writes only after checking all protected objects in the private kubeconfig",
  () =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      script.results.push(
        context,
        loopback,
        ...Array.from({ length: 7 }, () => result())
      );
      yield* withDisposableContext(
        env,
        consoleKubectl(env)(["create", "namespace", "agents"])
      ).pipe(Effect.provide(makeProcessFake(script)));
      expect(script.calls.map(({ args }) => args.slice(0, 2))).toEqual([
        ["config", "current-context"],
        ["config", "view"],
        ["get", "namespace"],
        ["get", "namespace"],
        ["get", "clusterrole/console-logs"],
        ["get", "serviceaccount/console"],
        ["get", "clusterrole/console-reader"],
        ["get", "clusterrolebinding/console-reader"],
        ["create", "namespace"],
      ]);
      expect(script.results).toEqual([]);
    })
);

it.effect.each([
  { accepted: true, expected: "yes" as const, probe: result("yes\n") },
  {
    accepted: true,
    expected: "no" as const,
    probe: result("no\n\n", 1, "Warning: resource is not namespace scoped\n"),
  },
  {
    accepted: false,
    expected: "no" as const,
    probe: result("", 2, "Forbidden\n"),
  },
  { accepted: false, expected: "no" as const, probe: result("no\n", 0) },
  { accepted: false, expected: "no" as const, probe: result("no\n", 2) },
  { accepted: false, expected: "yes" as const, probe: result("yes\n", 1) },
  {
    accepted: false,
    expected: "yes" as const,
    probe: result("Warning: unexpected stdout\nyes\n", 0),
  },
  { accepted: false, expected: "yes" as const, probe: result(" yes\n", 0) },
])(
  "matches $expected using stdout and kubectl status: $probe",
  ({ accepted, expected, probe }) =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      script.results.push(probe);
      const diagnostics: unknown[] = [];
      const current = yield* Console.Console;
      const outcome = yield* checkCanI(
        env,
        expected,
        "get",
        "pods",
        ["-n", "sandbox"],
        "log"
      ).pipe(
        Effect.provide(makeProcessFake(script)),
        Effect.provideService(Console.Console, {
          ...current,
          error: (...args: unknown[]) => {
            diagnostics.push(...args);
          },
        }),
        Effect.result
      );
      expect(outcome._tag).toBe(accepted ? "Success" : "Failure");
      if (outcome._tag === "Failure") {
        expect(outcome.failure.message).toContain(
          `(kubectl status ${probe.exitCode})`
        );
        expect(Runtime.getErrorExitCode(outcome.failure)).toBe(1);
      }
      expect(diagnostics).toEqual(
        probe.stderr === "" ? [] : [probe.stderr.trimEnd()]
      );
      expect(script.calls).toEqual([
        {
          args: [
            "auth",
            "can-i",
            "get",
            "pods",
            "-n",
            "sandbox",
            "--subresource=log",
            "--as=system:serviceaccount:agents:console",
          ],
          env,
        },
      ]);
    })
);

it.effect("preserves an unexpected command's non-zero exit code", () =>
  Effect.gen(function* () {
    const script = makeProcessScript();
    script.results.push(result("", 42));
    const failure = yield* consoleKubectl(env)(["apply", "-f", "-"]).pipe(
      Effect.provide(makeProcessFake(script)),
      Effect.flip
    );
    expect(Runtime.getErrorExitCode(failure)).toBe(42);
  })
);

it.effect(
  "probes the live reader resources and the scoped pod log boundary",
  () =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      script.results.push(
        ...Array.from({ length: 16 }, () => result("yes\n")),
        ...Array.from({ length: 12 }, () => result("no\n", 1)),
        result("yes\n"),
        result("yes\n"),
        ...Array.from({ length: 7 }, () => result("no\n", 1))
      );
      yield* checkConsoleRbac(env).pipe(
        Effect.provide(makeProcessFake(script))
      );
      expect(script.results).toEqual([]);
      const checks = script.calls.map(({ args }) =>
        args.slice(2, -1).join(" ")
      );
      expect(checks).toEqual(
        expect.arrayContaining([
          "list ingresses.networking.k8s.io --all-namespaces",
          "list deployments.apps --all-namespaces",
          "list events.events.k8s.io --all-namespaces",
          "get namespaces",
          "get events --all-namespaces",
          "get deployments.apps --all-namespaces",
          "get replicasets.apps --all-namespaces",
          "get pods -n agents --subresource=log",
          "get pods -n sandbox --subresource=log",
          "get pods -n photos --subresource=log",
          "get pods --all-namespaces --subresource=log",
          "create pods -n sandbox --subresource=exec",
          "get nodes --subresource=proxy",
        ])
      );
    })
);
