import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import {
  Console,
  Data,
  Effect,
  FileSystem,
  Layer,
  Runtime,
  Schema,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner, make } from "effect/process/ChildProcessSpawner";

import { sweep } from "./sweeper.ts";

const Labels = Schema.Struct({
  queued: Schema.NonEmptyString,
  stuck: Schema.NonEmptyString,
});
const checkoutLib = fileURLToPath(new URL("../lib/", import.meta.url));
const { env } = process;

class StartupError extends Data.TaggedError("StartupError")<{
  readonly code: number;
}> {
  override readonly [Runtime.errorExitCode] = this.code;
}

const configuredLib = env.FACTORY_LIB_DIR || "/usr/local/lib/factory";
const loadLabels = Effect.gen(function* loadLabels() {
  const fs = yield* FileSystem.FileSystem;
  const installed = yield* Effect.orElseSucceed(
    fs.exists(`${configuredLib}/factory.sh`),
    () => false
  );
  const dir = installed ? configuredLib : checkoutLib;
  return yield* fs.readFileString(`${dir}/labels.json`).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Labels))),
    Effect.tapError(() =>
      Console.error(
        `factory.sh: cannot read the label list from ${dir}/labels.json`
      )
    ),
    Effect.mapError(() => new StartupError({ code: 78 }))
  );
});

const TIMEOUT = /^(?<duration>\d+(?:\.\d+)?|\.\d+)(?<unit>[smhd]?)$/u;
const timeoutMillis = (value: string): number => {
  const { duration, unit } = TIMEOUT.exec(value)?.groups ?? {};
  if (duration === undefined) {
    return 0;
  }
  const seconds = Number(duration);
  const units = { d: 86_400, h: 3600, m: 60 };
  return seconds === 0
    ? Number.MAX_SAFE_INTEGER
    : seconds *
        (unit === "m" || unit === "h" || unit === "d" ? units[unit] : 1) *
        1000;
};

const ghBin = env.GH_BIN || "gh";
const spawner = Layer.effect(
  ChildProcessSpawner,
  ChildProcessSpawner.pipe(
    Effect.map((node) =>
      make((command) =>
        node.spawn(
          ChildProcess.isStandardCommand(command) && command.command === "gh"
            ? ChildProcess.make(ghBin, command.args, command.options)
            : command
        )
      )
    )
  )
);

const live = ProcessLive.pipe(
  Layer.provide(spawner),
  Layer.provideMerge(NodeServices.layer)
);

const main = Effect.gen(function* main() {
  const labels = yield* loadLabels;
  if (!env.FACTORY_REPOS) {
    yield* Console.error("FACTORY_REPOS required (comma-separated owner/name)");
    return yield* new StartupError({ code: 2 });
  }
  yield* sweep({
    driftCommits: Number(env.SWEEP_DRIFT_COMMITS || 50),
    dryRun: env.FACTORY_SWEEP_DRY_RUN === "true",
    labels,
    medicMax: Number(env.SWEEP_MEDIC_MAX_RETRIES || 4),
    ...(env.SWEEP_NOW ? { now: Number(env.SWEEP_NOW) } : {}),
    pingAfterHours: Number(env.SWEEP_PING_AFTER_H || 168),
    pingReviewer: env.SWEEP_PING_REVIEWER || "gwkline",
    redGraceHours: Number(env.SWEEP_RED_GRACE_H || 24),
    repos: env.FACTORY_REPOS.split(",")
      .map((repo) => repo.replaceAll(/\s/gu, ""))
      .filter(Boolean),
    retryAttempts: Number(env.FACTORY_RETRY_ATTEMPTS || 5),
    retryDelayMs: Number(env.FACTORY_RETRY_DELAY || 2) * 1000,
    skipAuth: Boolean(env.GH_AUTH_SKIP),
    timeoutMs: timeoutMillis(env.FACTORY_GH_TIMEOUT || "60"),
  });
}).pipe(Effect.provide(live));

NodeRuntime.runMain(main, { disableErrorReporting: true });
