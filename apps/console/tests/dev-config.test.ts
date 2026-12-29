import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Clock, Config, ConfigProvider, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { nowIso, nowSeconds, pinnedClock } from "../server/src/dev-clock.ts";
import {
  devFixtureConfig,
  devFleetDefaults,
} from "../server/src/dev-config.ts";

const readConfig = (env: Readonly<Record<string, string>>) =>
  devFixtureConfig.parse(ConfigProvider.fromEnvRecord(env));

it.effect("reads dev fixture settings from an injected provider", () =>
  Effect.gen(function* () {
    const config = yield* readConfig({
      CONSOLE_FIXTURE_CRONJOBS_DENIED: "true",
      CONSOLE_FIXTURE_EVENTS_DENIED: "true",
      CONSOLE_FIXTURE_INGRESSES_DENIED: "true",
      CONSOLE_FIXTURE_JOBS_DENIED: "true",
      CONSOLE_FIXTURE_KNOWLEDGE_STATE: "denied",
      CONSOLE_FIXTURE_LOCAL_DISK: "true",
      CONSOLE_FIXTURE_LOGS_DENIED: "true",
      CONSOLE_FIXTURE_MODELS_OFFLINE: "true",
      CONSOLE_FIXTURE_NAMESPACES_DENIED: "true",
      CONSOLE_FIXTURE_PODS_DENIED: "true",
      CONSOLE_FIXTURE_SERVICES_DENIED: "true",
      CONSOLE_FIXTURE_STORAGE_STATE: "partial",
      CONSOLE_SHOTS_NOW: "2026-12-10T11:00:00Z",
      CONSOLE_TRAINING_ENABLED: "true",
    });
    assert.deepEqual(config, {
      cronJobsDenied: true,
      eventsDenied: true,
      ingressesDenied: true,
      jobsDenied: true,
      knowledgeState: "denied",
      localDisk: true,
      logsDenied: true,
      modelsOffline: true,
      namespacesDenied: true,
      podsDenied: true,
      servicesDenied: true,
      shotsNow: Option.some("2026-12-10T11:00:00.000Z"),
      storageState: "partial",
      trainingEnabled: true,
    });
  })
);

it.effect(
  "defaults missing settings and preserves exact fixture flag matching",
  () =>
    Effect.gen(function* () {
      const config = yield* readConfig({
        CONSOLE_FIXTURE_KNOWLEDGE_STATE: "unknown",
        CONSOLE_FIXTURE_PODS_DENIED: "yes",
        CONSOLE_FIXTURE_SERVICES_DENIED: "TRUE",
      });
      assert.deepEqual(config, {
        cronJobsDenied: false,
        eventsDenied: false,
        ingressesDenied: false,
        jobsDenied: false,
        knowledgeState: "available",
        localDisk: false,
        logsDenied: false,
        modelsOffline: false,
        namespacesDenied: false,
        podsDenied: false,
        servicesDenied: false,
        shotsNow: Option.none(),
        storageState: "",
        trainingEnabled: false,
      });
    })
);

it.effect("reports an invalid screenshot instant as a config error", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      readConfig({ CONSOLE_SHOTS_NOW: "not-a-date" })
    );
    assert.include(error.message, "CONSOLE_SHOTS_NOW");
  })
);

it.effect(
  "uses the checked-in fleet snapshot only when no path is supplied",
  () =>
    Effect.gen(function* () {
      const read = (env: Readonly<Record<string, string>>) =>
        Config.String("CONSOLE_FLEET_SNAPSHOT_PATH").pipe(
          Effect.provide(
            devFleetDefaults(env).pipe(
              Layer.provide(
                ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))
              )
            )
          )
        );
      assert.equal(
        yield* read({}),
        fileURLToPath(
          new URL("../fixtures/fleet-snapshot.json", import.meta.url)
        )
      );
      assert.equal(
        yield* read({ CONSOLE_FLEET_SNAPSHOT_PATH: "/override.json" }),
        "/override.json"
      );
      assert.equal(yield* read({ CONSOLE_FLEET_SNAPSHOT_PATH: "" }), "");
    })
);

it.effect(
  "reads the active clock and can pin the fold and poll to the same instant",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(12_345);
      assert.equal(yield* nowIso, "1970-01-01T00:00:12.345Z");
      assert.equal(yield* nowSeconds, 12);

      const pin = "2026-12-10T11:00:00.987Z";
      const clock = pinnedClock(pin, yield* Clock.Clock);
      const [iso, seconds] = yield* Effect.all([nowIso, nowSeconds]).pipe(
        Effect.provideService(Clock.Clock, clock)
      );
      assert.equal(iso, pin);
      assert.equal(seconds, 1_796_900_400);
    })
);
