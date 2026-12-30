import { it } from "@effect/vitest";
import { evaluateFleetSnapshot } from "@homelab/domain/machine-fleet";
import { ConfigProvider, DateTime, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import type {
  InputFailure,
  publishConfigMap,
} from "../server/src/overview-evidence-inputs.ts";
import {
  emptyOverviewEvidence,
  refreshProvenance,
} from "../server/src/overview-evidence-rpc.ts";
import {
  isPersonalFleet,
  isPersonalOverview,
} from "../server/src/personal-evidence.ts";
import {
  collectPersonalFleet,
  collectPersonalOverview,
  runPersonalPublisher,
} from "../server/src/personal-publisher.ts";
import { fleetEvidenceOf } from "../web/src/machines/fleet-snapshot-evidence.ts";

const now = DateTime.makeUnsafe("2026-12-30T12:00:00Z").epochMilliseconds;
const workloads = [
  "/apis/apps/v1/namespaces/agents/deployments/console",
  "/apis/apps/v1/namespaces/agents/statefulsets/executor",
  "/apis/apps/v1/namespaces/agents/statefulsets/hermes",
  "/apis/apps/v1/namespaces/agents/statefulsets/t3code",
];
const schedules = [
  "agents/cronjobs/executor-backup",
  "database/cronjobs/pg-backup",
  "database/cronjobs/pg-restore-drill",
  "backup/cronjobs/nas-backup",
  "backup/cronjobs/nas-backup-verify",
  "backup/cronjobs/nas-restore-drill",
].map((path) => `/apis/batch/v1/namespaces/${path}`);

const healthy = (path: string) =>
  path.includes("/cronjobs/")
    ? {
        metadata: {
          creationTimestamp: "2026-12-01T00:00:00Z",
          name: path.split("/").at(-1),
          uid: path,
        },
        spec: {},
        status: {
          lastScheduleTime: "2026-12-30T10:00:00Z",
          lastSuccessfulTime: "2026-12-30T10:05:00Z",
        },
      }
    : {
        metadata: { generation: 2 },
        spec: { replicas: 1 },
        status: { observedGeneration: 2, readyReplicas: 1 },
      };

// Only `get` exists, so a list, metric or kubelet read cannot be issued.
const spy = (failure?: InputFailure) => {
  const paths: string[] = [];
  return {
    input: {
      get: <A>(path: string, schema: Schema.Decoder<A>) =>
        Effect.suspend(() => {
          paths.push(path);
          return failure
            ? Effect.fail(failure)
            : Schema.decodeUnknownEffect(schema)(healthy(path)).pipe(
                Effect.mapError((): InputFailure => "unavailable")
              );
        }),
    },
    paths,
  };
};

const withScope = (scope: string | undefined) =>
  Effect.provide(
    ConfigProvider.layer(
      ConfigProvider.fromUnknown(
        scope === undefined ? {} : { CONSOLE_PUBLISH_SCOPE: scope }
      )
    )
  );

for (const publisher of ["overview", "fleet"] as const) {
  for (const scope of [undefined, "", "all", "Personal", "personal,work"]) {
    it.effect(`${publisher} makes no calls with scope ${scope}`, () =>
      Effect.gen(function* () {
        const { input, paths } = spy();
        const write = vi.fn<typeof publishConfigMap>(() => Effect.succeed(""));
        yield* runPersonalPublisher(publisher, input, write).pipe(
          withScope(scope)
        );
        expect(paths).toEqual([]);
        expect(write).not.toHaveBeenCalled();
      })
    );
  }

  it.effect(`${publisher} requests only the allowlisted names`, () =>
    Effect.gen(function* () {
      const { input, paths } = spy();
      const write = vi.fn<typeof publishConfigMap>(() => Effect.succeed(""));
      yield* runPersonalPublisher(publisher, input, write).pipe(
        withScope("personal")
      );
      expect(paths.toSorted()).toEqual(
        (publisher === "overview"
          ? [...workloads, ...schedules]
          : workloads
        ).toSorted()
      );
      expect(write).toHaveBeenCalledOnce();
    })
  );
}

it.effect("reports scoped evidence and leaves the rest unknown", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now);
    const evidence = yield* collectPersonalOverview(spy().input);
    expect(evidence.connectivity.nodeConditions).toEqual([]);
    expect(evidence.deploy.state).toBe("unavailable");
    expect(evidence.workT3Capacity.state).toBe("unavailable");
    expect(
      Object.fromEntries(
        evidence.datasets.map(({ backup, id }) => [id, backup.state])
      )
    ).toEqual({
      executor: "ok",
      nas: "ok",
      photos: "unavailable",
      postgres: "ok",
      "work-t3": "unavailable",
    });
    expect(evidence.coverage?.workloads.map(({ state }) => state)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
    ]);
  })
);

it.effect("expires workload readiness when the publisher stops", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now);
    const evidence = yield* collectPersonalOverview(spy().input);
    const fleet = yield* collectPersonalFleet(spy().input);
    const later = refreshProvenance(
      evidence,
      DateTime.makeUnsafe(now + 180_000)
    );
    expect(later.coverage?.workloads.map(({ state }) => state)).toEqual(
      Array.from({ length: 4 }, () => "unknown")
    );
    const stale = evaluateFleetSnapshot(fleet, now + 901_000);
    expect(stale.status).toBe("stale");
    expect(stale.snapshot?.coverage?.workloads[0]?.state).toBe("unknown");
    expect(
      evaluateFleetSnapshot(fleet, now).snapshot?.coverage?.workloads[0]?.state
    ).toBe("ready");
  })
);

it.effect("never turns denied reads into health", () =>
  Effect.gen(function* () {
    const evidence = yield* collectPersonalOverview(spy("denied").input);
    expect(
      evidence.coverage?.workloads.every(({ state }) => state === "unknown")
    ).toBe(true);
    expect(
      evidence.provenance.sources.find(({ id }) => id === "backups")?.status
    ).toBe("denied");
  })
);

it.effect("gives Machines no host inventory to assess", () =>
  Effect.gen(function* () {
    const snapshot = yield* collectPersonalFleet(spy().input);
    const view = fleetEvidenceOf(
      AsyncResult.success({
        checkedAt: snapshot.generatedAt,
        message: null,
        snapshot,
        status: "ok" as const,
      })
    );
    expect(view.snapshot).toBeNull();
    expect(view.notice).toBe("Fleet snapshot covers personal workloads only");
    expect(view.coverage).toEqual(snapshot.coverage);
    expect(
      evaluateFleetSnapshot(
        { ...snapshot, hosts: [{}] },
        DateTime.makeUnsafe(snapshot.generatedAt).epochMilliseconds
      ).status
    ).toBe("malformed");
  })
);

it.effect.each([undefined, "denied", "unavailable"] as const)(
  "the readers accept what the publishers write when reads are %s",
  (failure) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      const overview = yield* collectPersonalOverview(spy(failure).input);
      const fleet = yield* collectPersonalFleet(spy(failure).input);
      const blank = emptyOverviewEvidence("2026-12-30T12:00:00.000Z");
      expect(isPersonalOverview(overview, blank, now)).toBe(true);
      expect(
        fleet.coverage &&
          isPersonalFleet({ ...fleet, coverage: fleet.coverage }, now)
      ).toBe(true);
    })
);
