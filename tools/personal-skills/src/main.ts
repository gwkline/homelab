#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { runFromEnv } from "./install.ts";
import { manifestEntries, renderManifest } from "./manifest.ts";

const Runtime = Layer.merge(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer
);

const renderManifestCommand = (dir: string) => {
  const program = manifestEntries(dir).pipe(Effect.provide(NodeServices.layer));
  return Effect.runPromise(
    program.pipe(
      Effect.match({
        onFailure: (error) => ({
          exitCode: 1,
          text: `[skills] ${error.message}`,
        }),
        onSuccess: (entries) => ({
          exitCode: 0,
          text: renderManifest(entries),
        }),
      })
    )
  );
};

const installCommand = (env: Readonly<Record<string, string | undefined>>) => {
  const program = runFromEnv(env).pipe(Effect.provide(Runtime));
  return Effect.runPromise(
    program.pipe(
      Effect.match({
        onFailure: (error) => ({
          exitCode: 1,
          stderr: [`[skills] FAILED: ${error.message}`],
          stdout: [],
        }),
        onSuccess: (outcome) => {
          const stderr = [
            ...outcome.errors.map((error) => `[skills] WARNING: ${error}`),
            ...outcome.warnings.map(
              (warning) => `[skills] WARNING: ${warning}`
            ),
          ];
          const stdout = outcome.notes.map((note) => `[skills] ${note}`);
          if (outcome.statusWritten) {
            stdout.push(`[skills] status written to ${outcome.statusFile}`);
          }
          let exitCode = 0;
          if (outcome.ok === false) {
            if (outcome.strict) {
              exitCode = 1;
              stderr.push(
                `[skills] STRICT: failing with ${outcome.errors.length} error(s)`
              );
            } else {
              stderr.push(
                `[skills] WARNING: degraded: ${outcome.errors.length} error(s); continuing under the pod degradation contract (last: ${outcome.errors.at(-1)})`
              );
            }
          }
          return { exitCode, stderr, stdout };
        },
      })
    )
  );
};

const [first, second] = process.argv.slice(2);

if (first === "manifest") {
  if (second === undefined) {
    console.error(`usage: ${process.argv[1]} manifest <skills-repo-dir>`);
    process.exitCode = 1;
  } else {
    const report = await renderManifestCommand(second);
    if (report.exitCode === 0) {
      console.log(report.text);
    } else {
      console.error(report.text);
    }
    process.exitCode = report.exitCode;
  }
} else if (typeof first === "string") {
  console.error(`usage: ${process.argv[1]} [manifest <dir>]`);
  process.exitCode = 1;
} else {
  const report = await installCommand(process.env);
  for (const line of report.stdout) {
    console.log(line);
  }
  for (const line of report.stderr) {
    console.error(line);
  }
  process.exitCode = report.exitCode;
}
