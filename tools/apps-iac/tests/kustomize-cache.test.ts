import { expect, it } from "@effect/vitest";
import { Process } from "@homelab/process";
import type { CommandSpec } from "@homelab/process/command";
import { Effect, Layer } from "effect";

import { kustomize } from "../src/objects.ts";
import { KustomizeCache } from "./kustomize-cache.ts";

const spec = (base: string, cwd: string): CommandSpec => ({
  args: ["kustomize", base],
  command: "kubectl",
  cwd,
});

const manifest = "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: fixture";
const fixture = (exitCodes: readonly number[] = [], stdout = manifest) => {
  const calls: CommandSpec[] = [];
  const source = Layer.succeed(
    Process,
    Process.of({
      run: (input) =>
        Effect.sync(() => ({
          command: input.command,
          exitCode: exitCodes[calls.push(input) - 1] ?? 0,
          stderr: "",
          stdout,
        })),
    })
  );
  return { calls, cached: Layer.merge(KustomizeCache, source) };
};

it.effect("reuses successful renders only for the same base and cwd", () => {
  const { calls, cached } = fixture();
  return Effect.gen(function* () {
    const first = spec("base", "/repo");
    const otherBase = spec("extra", "/repo");
    const otherCwd = spec("base", "/other");
    const [initial, second] = yield* Effect.all(
      [kustomize("base", "/repo"), kustomize("base", "/repo")],
      { concurrency: 2 }
    );
    expect(second).toEqual(initial);
    const [object] = initial;
    expect(object?.metadata.name).toBe("fixture");
    if (object) {
      Reflect.set(object.metadata, "name", "changed");
    }
    expect((yield* kustomize("base", "/repo"))[0]?.metadata.name).toBe(
      "fixture"
    );
    yield* kustomize("extra", "/repo");
    yield* kustomize("base", "/other");
    expect(calls).toEqual([first, otherBase, otherCwd]);
  }).pipe(Effect.provide(cached));
});

it.effect("retries failed renders and delegates unrelated commands", () => {
  const { calls, cached } = fixture([1]);
  return Effect.gen(function* () {
    const process = yield* Process;
    const build = spec("base", "/repo");
    const other: CommandSpec = { args: [], command: "kubectl" };
    expect(yield* Effect.flip(kustomize("base", "/repo"))).toMatchObject({
      _tag: "KustomizeError",
      exitCode: 1,
    });
    expect(yield* kustomize("base", "/repo")).toHaveLength(1);
    yield* kustomize("base", "/repo");
    yield* process.run(other);
    yield* process.run(other);
    expect(calls).toEqual([build, build, other, other]);
  }).pipe(Effect.provide(cached));
});

it.effect("caches a successful empty render", () => {
  const { calls, cached } = fixture([], "");
  return Effect.gen(function* () {
    expect(yield* kustomize("empty", "/repo")).toEqual([]);
    expect(yield* kustomize("empty", "/repo")).toEqual([]);
    expect(calls).toEqual([spec("empty", "/repo")]);
  }).pipe(Effect.provide(cached));
});
