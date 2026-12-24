#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Path } from "effect";

import { skillsError } from "./errors.ts";
import { cleanMessage, readStatus, statusPath } from "./status.ts";
import type { LinkResult } from "./store.ts";
import { linkGenerated } from "./store.ts";
import type { SyncOutcome } from "./sync.ts";
import { runFromEnv } from "./sync.ts";

const Runtime = Layer.merge(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer
);

interface Output {
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

const linkMessages = (result: LinkResult): readonly string[] => [
  ...result.warnings.map(
    (warning) => `skills-sync WARNING: ${cleanMessage(warning)}`
  ),
  ...result.removed.map((path) => `skills-sync: removed stale link ${path}`),
];

const syncOutput = (outcome: SyncOutcome): Output => ({
  stderr: linkMessages(outcome),
  stdout: [
    `skills-sync status: ${outcome.statusLine}`,
    `skills-sync OK: ref=${outcome.ref} commit=${outcome.commit.slice(0, 7)} skills=${outcome.skillCount} target=${outcome.target}`,
  ],
});

const attachPaths = (args: readonly string[]) => {
  const [first, second, third, fourth] = args;
  if (
    args.length === 2 &&
    first &&
    second &&
    !first.startsWith("--") &&
    !second.startsWith("--")
  ) {
    return { store: first, target: second };
  }
  if (
    args.length === 4 &&
    second &&
    fourth &&
    !second.startsWith("--") &&
    !fourth.startsWith("--")
  ) {
    if (first === "--store" && third === "--target") {
      return { store: second, target: fourth };
    }
    if (first === "--target" && third === "--store") {
      return { store: fourth, target: second };
    }
  }
  return null;
};

const dispatch = (
  [command = "sync", ...args]: readonly string[],
  env: Readonly<Record<string, string | undefined>>
) =>
  Effect.gen(function* cli() {
    if (command === "sync" && args.length === 0) {
      return syncOutput(yield* runFromEnv(env));
    }
    if (command === "attach") {
      const paths = attachPaths(args);
      if (paths === null) {
        return yield* skillsError(
          "config",
          "usage: skills-sync attach <storeDir> <targetDir> (or --store <storeDir> --target <targetDir>)"
        );
      }
      const path = yield* Path.Path;
      const linked = yield* linkGenerated(
        path.resolve(paths.store),
        paths.target
      );
      return { stderr: linkMessages(linked), stdout: [] };
    }
    if (command === "status" && args.length <= 1) {
      const file = args[0] ?? env.SKILLS_STATUS_FILE ?? "";
      const target = env.SKILLS_TARGET ?? "";
      if (file === "" && target === "") {
        return yield* skillsError(
          "config",
          "status requires a path, SKILLS_STATUS_FILE, or SKILLS_TARGET"
        );
      }
      const path = yield* Path.Path;
      const json = yield* readStatus(
        statusPath({ statusFile: file, target }, path)
      );
      return { stderr: [], stdout: [json] };
    }
    return yield* skillsError(
      "config",
      "usage: skills-sync [sync | attach <storeDir> <targetDir> | status [statusFile]]"
    );
  });

process.exitCode = await Effect.runPromise(
  dispatch(process.argv.slice(2), process.env).pipe(
    Effect.provide(Runtime),
    Effect.match({
      onFailure: (error) => {
        console.error(`skills-sync FAILED: ${cleanMessage(error.message)}`);
        return 1;
      },
      onSuccess: (output) => {
        for (const line of output.stdout) {
          console.log(line);
        }
        for (const line of output.stderr) {
          console.error(line);
        }
        return 0;
      },
    })
  )
);
