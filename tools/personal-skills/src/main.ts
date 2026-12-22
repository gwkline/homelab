#!/usr/bin/env node
import { constants } from "node:os";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Layer, Path } from "effect";
import { Argument, Command } from "effect/cli";

import { isFile } from "./fs-utils.ts";
import { runFromEnv } from "./install.ts";
import { manifestEntries, renderManifest } from "./manifest.ts";

const runtime = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

const fail = (message: string) =>
  Console.error(message).pipe(Effect.andThen(Effect.fail(1)));

const [first, second] = process.argv.slice(2);
const usage = fail(
  `usage: ${process.argv[1]} ${first === "manifest" ? "manifest <skills-repo-dir>" : "[manifest <dir>]"}`
);

const manifest = Command.make(
  "manifest",
  { dir: Argument.String("skills-repo-dir") },
  ({ dir }) =>
    Effect.gen(function* printManifest() {
      const path = yield* Path.Path;
      const exists = yield* isFile(path.join(dir, "skills.yaml")).pipe(
        Effect.orElseSucceed(() => false)
      );
      if (!exists) {
        return yield* usage;
      }
      const entries = yield* manifestEntries(dir).pipe(
        Effect.catch((error) => fail(`[skills] ${error.message}`))
      );
      if (entries.length > 0) {
        yield* Console.log(renderManifest(entries));
      }
    })
);

const install = Command.make("install-personal-skills", {}, () =>
  Effect.gen(function* installSkills() {
    const outcome = yield* runFromEnv(process.env).pipe(
      Effect.catch((error) => fail(`[skills] FAILED: ${error.message}`))
    );
    for (const note of outcome.notes) {
      yield* Console.log(`[skills] ${note}`);
    }
    if (outcome.statusWritten) {
      yield* Console.log(`[skills] status written to ${outcome.statusFile}`);
    }
    for (const warning of [...outcome.errors, ...outcome.warnings]) {
      yield* Console.error(`[skills] WARNING: ${warning}`);
    }
    if (!outcome.ok) {
      if (outcome.strict) {
        return yield* fail(
          `[skills] STRICT: failing with ${outcome.errors.length} error(s)`
        );
      }
      yield* Console.error(
        `[skills] WARNING: degraded: ${outcome.errors.length} error(s); continuing under the pod degradation contract (last: ${outcome.errors.at(-1)})`
      );
    }
  })
).pipe(Command.withSubcommands([manifest]));

const run = Command.runWith(install, { version: "0.1.0" });

const program = Effect.gen(function* dispatch() {
  if (first === undefined || first === "") {
    return yield* run([]);
  }
  if (first === "manifest" && second !== undefined && second !== "") {
    // The manifest path is literal; later operands are ignored.
    return yield* run([first, "--", second]);
  }
  return yield* usage;
});

const abort = new AbortController();
const interrupt = (signal: NodeJS.Signals) => {
  if (!abort.signal.aborted) {
    process.exitCode = 128 + constants.signals[signal];
    abort.abort();
  }
};

process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
  const exitCode = await Effect.runPromise(
    program.pipe(
      Effect.provide(runtime),
      Effect.match({ onFailure: () => 1, onSuccess: () => 0 })
    ),
    { signal: abort.signal }
  );
  if (!abort.signal.aborted) {
    process.exitCode = exitCode;
  }
} catch (error) {
  if (!abort.signal.aborted) {
    throw error;
  }
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
