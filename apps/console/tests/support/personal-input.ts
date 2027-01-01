import { Effect, Schema } from "effect";

import type { InputFailure } from "../../server/src/overview-evidence-inputs.ts";
import type { Reader } from "../../server/src/personal-backups.ts";

const object = (path: string, at: string) =>
  path.includes("/cronjobs/")
    ? {
        metadata: {
          creationTimestamp: "2026-01-01T00:00:00Z",
          name: path.split("/").at(-1),
          uid: path,
        },
        spec: {},
        status: { lastScheduleTime: at, lastSuccessfulTime: at },
      }
    : {
        metadata: { generation: 1 },
        spec: { replicas: 1 },
        status: { observedGeneration: 1, readyReplicas: 1 },
      };

// Stands in for the API server: every named object is healthy as of `at`,
// except those whose path ends with a failed name.
export const personalInput = (at: string, ...failed: string[]): Reader => ({
  get: <A>(path: string, schema: Schema.Decoder<A>) =>
    failed.some((name) => path.endsWith(`/${name}`))
      ? Effect.fail<InputFailure>("unavailable")
      : Schema.decodeUnknownEffect(schema)(object(path, at)).pipe(
          Effect.mapError((): InputFailure => "unavailable")
        ),
});
