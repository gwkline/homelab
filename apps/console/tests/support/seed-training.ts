import { NodeRuntime } from "@effect/platform-node";
import { DEFAULT_PG_CONFIG } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Clock, Config, Effect } from "effect";

import { publishTrainingRun, writeTrainingArtifacts } from "./training-run.ts";

NodeRuntime.runMain(
  Effect.gen(function* () {
    const url = yield* Config.Redacted("CONSOLE_TRAINING_DATABASE_URL");
    const completedAt = (yield* Clock.currentTimeMillis) - 1000;
    yield* Effect.andThen(
      writeTrainingArtifacts(completedAt),
      publishTrainingRun(completedAt, completedAt, 65)
    ).pipe(Effect.provide(layer({ ...DEFAULT_PG_CONFIG, url })));
  })
);
