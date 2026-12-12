import { it } from "@effect/vitest";
import { ProcessError } from "@homelab/process/errors";
import {
  ProcessDown,
  makeProcessFake,
  makeProcessScript,
} from "@homelab/process/fake";
import { Process } from "@homelab/process/process";
import { Cause, Effect, Exit } from "effect";
import { assert } from "vitest";

it.effect("the fake replays scripted results and records each call", () =>
  Effect.gen(function* () {
    const script = makeProcessScript();
    script.results.push({
      command: "git",
      exitCode: 0,
      stdout: "on branch main",
      stderr: "",
    });
    const process = yield* Effect.provide(Process, makeProcessFake(script));
    const result = yield* process.run({
      command: "git",
      args: ["status", "--porcelain"],
    });
    assert.equal(result.stdout, "on branch main");
    assert.lengthOf(script.calls, 1);
    assert.deepEqual(script.calls[0]?.args, ["status", "--porcelain"]);
  })
);

it.effect("the fake fails when no scripted answer remains", () =>
  Effect.gen(function* () {
    const process = yield* Effect.provide(
      Process,
      makeProcessFake(makeProcessScript())
    );
    const exit = yield* Effect.exit(
      process.run({ command: "gh", args: ["pr", "list"] })
    );
    assert.isTrue(Exit.isFailure(exit));
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    assert.isTrue(error instanceof ProcessError);
    assert.equal(error instanceof ProcessError ? error.kind : "", "spawn");
  })
);

it.effect("the degraded boundary names the failure instead of throwing", () =>
  Effect.gen(function* () {
    const process = yield* Effect.provide(Process, ProcessDown);
    const exit = yield* Effect.exit(
      process.run({ command: "kubectl", args: ["get", "nodes"] })
    );
    assert.isTrue(Exit.isFailure(exit));
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    assert.isTrue(error instanceof ProcessError);
    assert.equal(error instanceof ProcessError ? error.kind : "", "spawn");
  })
);
