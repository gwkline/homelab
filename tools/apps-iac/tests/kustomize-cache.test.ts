import { expect, it } from "@effect/vitest";
import { Process } from "@homelab/process";
import type { CommandSpec } from "@homelab/process/command";
import { Effect, Layer } from "effect";

import { KustomizeCache } from "./kustomize-cache.ts";

const spec = (base: string, cwd: string): CommandSpec => ({
  args: ["kustomize", base],
  command: "kubectl",
  cwd,
});

const fixture = (exitCodes: readonly number[] = []) => {
  const calls: CommandSpec[] = [];
  const source = Layer.succeed(
    Process,
    Process.of({
      run: (input) =>
        Effect.sync(() => ({
          command: input.command,
          exitCode: exitCodes[calls.push(input) - 1] ?? 0,
          stderr: "",
          stdout: "",
        })),
    })
  );
  return { calls, cached: KustomizeCache.pipe(Layer.provide(source)) };
};

it.effect("reuses successful renders only for the same base and cwd", () => {
  const { calls, cached } = fixture();
  return Effect.gen(function* () {
    const process = yield* Process;
    const first = spec("base", "/repo");
    const otherBase = spec("extra", "/repo");
    const otherCwd = spec("base", "/other");
    const initial = yield* process.run(first);
    expect(yield* process.run(first)).toBe(initial);
    yield* process.run(otherBase);
    yield* process.run(otherCwd);
    expect(calls).toEqual([first, otherBase, otherCwd]);
  }).pipe(Effect.provide(cached));
});

it.effect("retries failed renders and delegates unrelated commands", () => {
  const { calls, cached } = fixture([1]);
  return Effect.gen(function* () {
    const process = yield* Process;
    const build = spec("base", "/repo");
    const other: CommandSpec = { args: [], command: "kubectl" };
    expect((yield* process.run(build)).exitCode).toBe(1);
    expect((yield* process.run(build)).exitCode).toBe(0);
    yield* process.run(build);
    yield* process.run(other);
    yield* process.run(other);
    expect(calls).toEqual([build, build, other, other]);
  }).pipe(Effect.provide(cached));
});
