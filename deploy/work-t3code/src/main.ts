import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { MigrationModes } from "./config.ts";
import { parseConfig } from "./decode.ts";
import { isMigrationError, migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";
import { isWithin, resolveNonStrict } from "./paths.ts";
import { run } from "./run.ts";
import { validate } from "./validate.ts";

const USAGE = "usage: migrate-storage.ts {precopy,final,verify} CONFIG AUDIT";
const HELP = `${USAGE}

Copy only work PVCs to an existing verified filesystem. Never edit the source.
A final copy requires the runner to be gracefully stopped. This script neither
formats disks nor changes Kubernetes resources.

options:
  -h, --help  show this help message and exit`;

const usage = (): Effect.Effect<number> => Effect.as(Console.error(USAGE), 2);

const decodeMode = Schema.decodeUnknownEffect(MigrationModes);

const reportError = (error: MigrationError): Effect.Effect<number> =>
  Effect.as(Console.error(error.message), 1);

const program = (
  argv: readonly string[]
): Effect.Effect<number, never, FileSystem.FileSystem | ChildProcessSpawner> =>
  Effect.gen(function* mainProgram() {
    const endOptions = argv.indexOf("--");
    const options = endOptions === -1 ? argv : argv.slice(0, endOptions);
    if (options.includes("-h") || options.includes("--help")) {
      return yield* Effect.as(Console.log(HELP), 0);
    }
    const args =
      endOptions === -1 ? argv : [...options, ...argv.slice(endOptions + 1)];
    if (
      args.length !== 3 ||
      options.some((arg) => arg.startsWith("-") && arg !== "-")
    ) {
      return yield* usage();
    }
    const [modeText, configPath, auditPath] = args;
    if (
      modeText === undefined ||
      configPath === undefined ||
      auditPath === undefined
    ) {
      return yield* usage();
    }
    const mode = yield* decodeMode(modeText).pipe(
      Effect.orElseSucceed(() => null)
    );
    if (mode === null) {
      return yield* usage();
    }

    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(configPath)
      .pipe(
        Effect.mapError(() =>
          migrationError("config", "cannot read the private config")
        )
      );
    const config = yield* parseConfig(text);
    const mount = yield* validate(config);

    const audit = yield* resolveNonStrict(fs, auditPath);
    if (!isWithin(audit, mount)) {
      return yield* migrationError(
        "audit",
        "audit must reside on the verified filesystem"
      );
    }
    for (const volume of config.volumes) {
      const destination = yield* resolveNonStrict(fs, volume.destination);
      if (isWithin(audit, destination) || isWithin(destination, audit)) {
        return yield* migrationError(
          "audit",
          "audit and destination volumes must not overlap"
        );
      }
    }

    process.umask(0o077);
    yield* run(config, mode, audit);
    return 0;
  }).pipe(Effect.catchIf(isMigrationError, reportError));

const [, entry] = process.argv;
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(entry)).href
) {
  process.exitCode = await Effect.runPromise(
    program(process.argv.slice(2)).pipe(Effect.provide(NodeServices.layer))
  );
}

export { program };
