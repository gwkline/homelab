import { it } from "@effect/vitest";
import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { InputFailure } from "../server/src/overview-evidence-inputs.ts";
import type { Reader } from "../server/src/personal-backups.ts";
import {
  collectPersonalFleet,
  collectPersonalOverview,
} from "../server/src/personal-publisher.ts";
import { accepted, at, readFiles } from "./support/personal-files.ts";

// Second precision, as the API server writes times.
const recent = "2026-12-30T11:00:00Z";
const old = "2026-01-01T00:00:00Z";

const cluster = (cronJob: object, workload: object): Reader => ({
  get: <A>(path: string, schema: Schema.Decoder<A>) =>
    Schema.decodeUnknownEffect(schema)(
      path.includes("/cronjobs/")
        ? {
            metadata: {
              creationTimestamp: old,
              name: path.split("/").at(-1),
              uid: path,
            },
            spec: {},
            ...cronJob,
          }
        : {
            metadata: { generation: 2 },
            spec: { replicas: 2 },
            status: { observedGeneration: 2, readyReplicas: 2 },
            ...workload,
          }
    ).pipe(Effect.mapError((): InputFailure => "unavailable")),
});

const succeeded = (time: string) => ({
  status: { lastScheduleTime: time, lastSuccessfulTime: time },
});
const created = (creationTimestamp: string) => ({
  metadata: { creationTimestamp, name: "new", uid: "new" },
});

it.effect.each<{ name: string; cronJob: object; workload: object }>([
  { cronJob: succeeded(recent), name: "recent success", workload: {} },
  { cronJob: succeeded(old), name: "overdue success", workload: {} },
  { cronJob: {}, name: "never run and overdue", workload: {} },
  { cronJob: created(recent), name: "never run yet", workload: {} },
  {
    cronJob: created("2027-01-01T00:00:00Z"),
    name: "a schedule created in the future",
    workload: {},
  },
  {
    cronJob: { spec: { suspend: true } },
    name: "suspended, never run",
    workload: {},
  },
  {
    cronJob: { ...succeeded(old), spec: { suspend: true } },
    name: "suspended after success",
    workload: {},
  },
  {
    cronJob: {
      status: {
        lastScheduleTime: "2026-12-30T11:30:00Z",
        lastSuccessfulTime: recent,
      },
    },
    name: "an unconfirmed latest run",
    workload: {},
  },
  {
    cronJob: succeeded(recent),
    name: "a degraded workload",
    workload: { status: { observedGeneration: 2 } },
  },
  {
    cronJob: succeeded(recent),
    name: "a scaled-down workload",
    workload: { spec: { replicas: 0 } },
  },
  {
    cronJob: succeeded(recent),
    name: "an unobserved generation",
    workload: { status: { observedGeneration: 1 } },
  },
])("reads what the publishers write for $name", ({ cronJob, workload }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(at).epochMilliseconds);
    const input = cluster(cronJob, workload);
    const files = {
      fleet: yield* collectPersonalFleet(input),
      overview: yield* collectPersonalOverview(input),
    };
    expect(yield* readFiles(files, undefined)).toEqual(accepted);
  })
);
