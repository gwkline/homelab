// oxlint-disable promise/prefer-await-to-callbacks -- Effect combinators
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { runPrepare } from "./prepare.ts";

const installedSkills = "/usr/local/lib/skills-lib.sh";
const checkoutSkills = fileURLToPath(
  new URL("../../shared/skills-lib.sh", import.meta.url)
);
const decodeStatus = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.String, ok: Schema.Literal(false) })
  )
);

const skillsFailureReason = Effect.fnUntraced(function* readSkillsFailure(
  fs: FileSystem.FileSystem
) {
  const target = process.env.SKILLS_TARGET;
  const statusFile =
    process.env.SKILLS_STATUS_FILE ||
    (target && path.join(path.dirname(target), "skills-sync", "status.json"));
  if (!statusFile) {
    return null;
  }
  return yield* fs.readFileString(statusFile).pipe(
    Effect.flatMap(decodeStatus),
    Effect.map((status) => status.error),
    Effect.orElseSucceed(() => null)
  );
});

const main = Effect.gen(function* prepareMain() {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const isFile = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false)
    );

  const syncSkills = Effect.fnUntraced(function* syncSourcedSkills() {
    const lib = (yield* isFile(installedSkills))
      ? installedSkills
      : checkoutSkills;
    if (lib === checkoutSkills && !(yield* isFile(lib))) {
      return false;
    }
    const result = yield* Effect.scoped(
      spawner
        .spawn(
          ChildProcess.make(
            "sh",
            [
              "-eu",
              "-c",
              '. "$1"; if skills_sync; then exit 0; else exit 78; fi',
              "prepare",
              lib,
            ],
            {
              extendEnv: true,
              stderr: "inherit",
              stdin: "inherit",
              stdout: "inherit",
            }
          )
        )
        .pipe(Effect.flatMap((child) => child.exitCode))
    ).pipe(Effect.option);
    if (result._tag === "Some" && result.value === 0) {
      return true;
    }
    const reason = yield* skillsFailureReason(fs);
    return yield* Effect.fail({ reason });
  });

  return yield* runPrepare(process.env, { syncSkills });
});

NodeRuntime.runMain(
  main.pipe(
    Effect.provide(ProcessLive.pipe(Layer.provideMerge(NodeServices.layer)))
  )
);
