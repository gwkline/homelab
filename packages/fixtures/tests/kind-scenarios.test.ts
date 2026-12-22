import { NodeFileSystem } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Effect, Fiber, Layer, Stream } from "effect";
import * as FileSystem from "effect/FileSystem";
import { TestClock } from "effect/testing";

import { KindTools } from "../kind/kind-tools.ts";
import { runScenarios } from "../kind/walk.ts";

const result = (
  stdout = "",
  exitCode = 0,
  command: CommandResult["command"] = "kubectl"
): CommandResult => ({ command, exitCode, stderr: "", stdout });

const backOff = {
  metadata: { name: "crashy" },
  status: {
    containerStatuses: [
      { name: "main", state: { waiting: { reason: "CrashLoopBackOff" } } },
    ],
  },
};
const snapshot = (items: readonly unknown[]) =>
  result(JSON.stringify({ items, metadata: { resourceVersion: "42" } }));
const readyChecks = [
  result("Running"),
  result("Running"),
  result("Running"),
  result("Succeeded"),
  result("Running"),
  result("no\n", 1),
];

const fakeFileSystem = FileSystem.layerNoop({
  makeTempDirectoryScoped: () => Effect.succeed("/fake-kind"),
  writeFileString: () => Effect.void,
});

const setup = (
  results: readonly CommandResult[],
  options: { keep?: boolean; events?: readonly string[] } = {}
) => {
  const script = makeProcessScript();
  script.results.push(...results);
  const local: string[][] = [];
  const watches: { url: string; config: string }[] = [];
  const tools = Layer.succeed(
    KindTools,
    KindTools.of({
      run: (command, args) =>
        Effect.sync(() => {
          local.push([command, ...args]);
          return command === "kind" ? "fixture kubeconfig" : "";
        }),
      watch: (url, _seconds, env) =>
        Stream.unwrap(
          Effect.sync(() => {
            watches.push({ url, config: env.KUBECONFIG });
            return Stream.fromIterable(options.events ?? []);
          })
        ),
    })
  );
  return {
    calls: script.calls,
    local,
    watches,
    walk: runScenarios({
      cluster: "fixture",
      keep: options.keep ?? false,
      seconds: 10,
    }).pipe(
      Effect.provide(Layer.mergeAll(makeProcessFake(script), tools)),
      Effect.result
    ),
  };
};

const seeded = (before = snapshot([backOff])) => [
  result("kind-fixture\n"),
  result("", 0, "git"),
  result(),
  before,
  result(),
  result(),
];

it.effect(
  "checks the original context and removes the private kubeconfig on refusal",
  () =>
    Effect.gen(function* () {
      const fixture = setup([result("not-kind-fixture")]);
      const outcome = yield* fixture.walk;
      expect(outcome).toMatchObject({
        failure: {
          message: "the exported kubeconfig does not point at kind-fixture",
        },
      });
      expect(fixture.calls.map(({ args }) => args)).toEqual([
        ["config", "current-context"],
      ]);
      expect(fixture.local).toEqual([
        ["kind", "get", "kubeconfig", "--name", "fixture"],
      ]);
      const config = fixture.calls[0]?.env?.KUBECONFIG ?? "";
      expect(config).toMatch(/console-e2e-kube\..+\/config$/u);
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.exists(config)).toBe(false);
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("blocks seed application when regeneration shows drift", () =>
  Effect.gen(function* () {
    const fixture = setup([result("kind-fixture"), result("", 1, "git")]);
    const outcome = yield* fixture.walk;
    expect(outcome).toMatchObject({
      failure: {
        message: expect.stringContaining("committed seed does not match"),
      },
    });
    expect(fixture.calls.map(({ command }) => command)).toEqual([
      "kubectl",
      "git",
    ]);
    expect(fixture.local.at(-1)).toEqual([
      "node",
      "--experimental-strip-types",
      "packages/fixtures/kind/gen-seed.mjs",
    ]);
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect(
  "replays a pre-seed resource version with the verified kubeconfig and skips node-down in keep mode",
  () =>
    Effect.gen(function* () {
      const fixture = setup([...seeded(snapshot([])), ...readyChecks], {
        keep: true,
        events: [
          JSON.stringify({ type: "DELETED", object: backOff }),
          JSON.stringify({ type: "MODIFIED", object: backOff }),
          JSON.stringify({
            type: "ERROR",
            object: { message: "do not consume after the match" },
          }),
        ],
      });
      expect(yield* fixture.walk).toMatchObject({ _tag: "Success" });
      const config = fixture.calls[0]?.env?.KUBECONFIG;
      expect(fixture.watches).toEqual([
        {
          config,
          url: "/api/v1/namespaces/sandbox/pods?fieldSelector=metadata.name%3Dcrashy&watch=true&resourceVersion=42&timeoutSeconds=10",
        },
      ]);
      expect(
        fixture.calls
          .filter(({ command }) => command === "kubectl")
          .every(({ env }) => env?.KUBECONFIG === config)
      ).toBe(true);
      expect(fixture.local.map(([command]) => command)).toEqual([
        "kind",
        "node",
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("fails when the watch ends without observing the crash loop", () =>
  Effect.gen(function* () {
    const fixture = setup(seeded(snapshot([])));
    expect(yield* fixture.walk).toMatchObject({
      failure: {
        message: "did not observe crashy in CrashLoopBackOff within 10s",
      },
    });
    expect(fixture.calls.at(-1)?.args).toContain(
      "packages/fixtures/kind/seed/rbac-denied.yaml"
    );
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("fails when the watch returns an error event", () =>
  Effect.gen(function* () {
    const fixture = setup(seeded(snapshot([])), {
      events: [
        JSON.stringify({ type: "ERROR", object: { message: "expired" } }),
      ],
    });
    expect(yield* fixture.walk).toMatchObject({
      failure: { message: "the API server rejected the crashy watch" },
    });
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("restarts the worker after observing Ready become Unknown", () =>
  Effect.gen(function* () {
    const fixture = setup([
      ...seeded(),
      ...readyChecks,
      result("fixture-worker\n"),
      result("True"),
      result("Unknown"),
    ]);
    const walk = yield* Effect.forkChild(fixture.walk);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(walk)).toMatchObject({ _tag: "Success" });
    expect(fixture.watches).toEqual([]);
    expect(fixture.local.slice(-2)).toEqual([
      ["docker", "stop", "fixture-worker"],
      ["docker", "start", "fixture-worker"],
    ]);
  }).pipe(Effect.provide(fakeFileSystem))
);

it.effect("restarts a stopped worker even if it never becomes NotReady", () =>
  Effect.gen(function* () {
    const fixture = setup([
      ...seeded(),
      ...readyChecks,
      result("fixture-worker\n"),
      result("True"),
      result("True"),
      result("node diagnostic"),
    ]);
    const walk = yield* Effect.forkChild(fixture.walk);
    yield* TestClock.adjust("10 seconds");
    expect(yield* Fiber.join(walk)).toMatchObject({
      failure: {
        message: "timed out waiting for fixture-worker NotReady (last: True)",
      },
    });
    expect(fixture.calls.at(-1)?.args).toEqual([
      "get",
      "node",
      "fixture-worker",
      "-o",
      "wide",
    ]);
    expect(fixture.local.slice(-2)).toEqual([
      ["docker", "stop", "fixture-worker"],
      ["docker", "start", "fixture-worker"],
    ]);
  }).pipe(Effect.provide(fakeFileSystem))
);
