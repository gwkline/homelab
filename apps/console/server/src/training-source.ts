import type {
  ReleaseChange,
  ReleaseResult,
  TrainingData,
} from "@homelab/api/training";
import { Context, Effect, Layer } from "effect";

// The model factory's adapter boundary. `change` receives only confirmed
// requests from an authorized operator, and owns recording them.
export class TrainingSource extends Context.Service<
  TrainingSource,
  {
    readonly read: Effect.Effect<TrainingData>;
    readonly change: (
      actor: string,
      change: ReleaseChange
    ) => Effect.Effect<ReleaseResult>;
  }
>()("console/TrainingSource") {}

export const TrainingSourceUnconfigured = Layer.succeed(TrainingSource, {
  change: () => Effect.succeed("unconfigured"),
  read: Effect.succeed<TrainingData>({ _tag: "unconfigured" }),
});
