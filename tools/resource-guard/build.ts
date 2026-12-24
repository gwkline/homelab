import { constants } from "node:os";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { build } from "esbuild";

import { isMain } from "./runtime.ts";

const signalNumbers: Readonly<Record<string, number | undefined>> =
  constants.signals;

const buildRuntime = Effect.fnUntraced(function* buildRuntime(output: string) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  yield* fs.makeDirectory(output, { recursive: true });
  const compiler = yield* spawner.spawn(
    ChildProcess.make(
      "cc",
      [
        "-std=c11",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-O2",
        `-DNODE_BIN="${process.execPath}"`,
        "tools/resource-guard/launch.c",
        "-o",
        `${output}/launch`,
      ],
      {
        detached: false,
        stderr: "inherit",
        stdin: "inherit",
        stdout: "inherit",
      }
    )
  );
  const status = yield* compiler.exitStatus;
  if (status._tag === "Signaled") {
    return 128 + (signalNumbers[status.signal] ?? 0);
  }
  if (status.code !== 0) {
    return status.code;
  }
  yield* Effect.tryPromise(() =>
    build({
      bundle: true,
      entryPoints: {
        guard: "tools/resource-guard/main.ts",
        install: "tools/build-shims/install-main.ts",
        shim: "tools/build-shims/shim-main.ts",
      },
      format: "esm",
      logLevel: "info",
      outExtension: { ".js": ".mjs" },
      outdir: output,
      platform: "node",
      target: "node24",
    })
  );
  return 0;
}, Effect.scoped);

if (isMain(import.meta.url)) {
  const [output] = process.argv.slice(2);
  NodeRuntime.runMain(
    (output === undefined
      ? Console.error(
          "usage: node tools/resource-guard/build.ts OUTPUT_DIR"
        ).pipe(Effect.as(2))
      : buildRuntime(output)
    ).pipe(
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
