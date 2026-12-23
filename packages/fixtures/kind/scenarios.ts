import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Config, Effect, Layer, Option } from "effect";
import { Argument, Command } from "effect/cli";

import { kindToolsLive } from "./kind-tools.ts";
import { ScenarioError } from "./scenario-error.ts";
import { runScenarios } from "./walk.ts";

const cli = Command.make(
  "scenarios",
  { cluster: Argument.String("cluster-name").pipe(Argument.optional) },
  Effect.fnUntraced(function* ({ cluster }) {
    const timeout = yield* Config.String("CONSOLE_E2E_TIMEOUT").pipe(
      Config.withDefault("300")
    );
    const seconds = Number(timeout || "300");
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
      return yield* new ScenarioError({
        message: "CONSOLE_E2E_TIMEOUT must be a positive integer",
      });
    }
    const fallback = yield* Config.String("CONSOLE_E2E_KIND").pipe(
      Config.withDefault("console-e2e")
    );
    const keep = yield* Config.String("CONSOLE_E2E_KEEP").pipe(
      Config.withDefault("0")
    );
    yield* runScenarios({
      cluster: Option.getOrElse(cluster, () => "") || fallback || "console-e2e",
      keep: keep === "1",
      seconds,
    });
  })
);

if (
  process.argv[1] !== undefined &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(
    Command.run(cli, { version: "0.1.0" }).pipe(
      Effect.provide(
        Layer.merge(ProcessLive, kindToolsLive).pipe(
          Layer.provideMerge(NodeServices.layer)
        )
      )
    )
  );
}
