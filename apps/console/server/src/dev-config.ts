import { fileURLToPath } from "node:url";

import { Config, ConfigProvider, Effect, Layer, Schema } from "effect";

import { FleetMaxAgeSeconds } from "./fleet-snapshot.ts";
import { personalEvidenceOnly } from "./personal-scope.ts";

const enabled = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((value) => value === "true")
  );

export const devFixtureConfig = Config.all({
  cronJobsDenied: enabled("CONSOLE_FIXTURE_CRONJOBS_DENIED"),
  eventsDenied: enabled("CONSOLE_FIXTURE_EVENTS_DENIED"),
  ingressesDenied: enabled("CONSOLE_FIXTURE_INGRESSES_DENIED"),
  jobsDenied: enabled("CONSOLE_FIXTURE_JOBS_DENIED"),
  knowledgeState: Config.String("CONSOLE_FIXTURE_KNOWLEDGE_STATE").pipe(
    Config.withDefault("available"),
    Config.map((state) =>
      state === "denied" || state === "unconfigured" ? state : "available"
    )
  ),
  localDisk: enabled("CONSOLE_FIXTURE_LOCAL_DISK"),
  logsDenied: enabled("CONSOLE_FIXTURE_LOGS_DENIED"),
  modelsOffline: enabled("CONSOLE_FIXTURE_MODELS_OFFLINE"),
  namespacesDenied: enabled("CONSOLE_FIXTURE_NAMESPACES_DENIED"),
  podsDenied: enabled("CONSOLE_FIXTURE_PODS_DENIED"),
  servicesDenied: enabled("CONSOLE_FIXTURE_SERVICES_DENIED"),
  shotsNow: Config.schema(Schema.DateFromString, "CONSOLE_SHOTS_NOW").pipe(
    Config.map((date) => date.toISOString()),
    Config.option
  ),
  storageState: Config.String("CONSOLE_FIXTURE_STORAGE_STATE").pipe(
    Config.withDefault("")
  ),
  trainingEnabled: enabled("CONSOLE_TRAINING_ENABLED"),
});

const fleetSnapshotPath = "CONSOLE_FLEET_SNAPSHOT_PATH";
const overviewEvidencePath = "CONSOLE_OVERVIEW_EVIDENCE_PATH";
const personalOnlyFlag = "CONSOLE_PERSONAL_EVIDENCE_ONLY";
const fixturePath = fileURLToPath(
  new URL("../../fixtures/fleet-snapshot.json", import.meta.url)
);

export const devFleetDefaults = (env?: Record<string, string>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const supplied = ConfigProvider.fromEnv({
        env,
        preserveEmptyStrings: true,
      });
      const ownFleet = yield* supplied.load([fleetSnapshotPath]);
      const ownOverview = yield* supplied.load([overviewEvidencePath]);
      const ownFlag = yield* supplied.load([personalOnlyFlag]);
      const defaults = ConfigProvider.fromUnknown({
        // The checked-in fixtures are synthetic and predate the personal scope,
        // which still applies to any snapshot supplied from elsewhere.
        ...(ownFleet === undefined &&
          ownOverview === undefined &&
          ownFlag === undefined && { [personalOnlyFlag]: "false" }),
        [fleetSnapshotPath]: fixturePath,
      });
      const provider = supplied.pipe(ConfigProvider.orElse(defaults));
      const config = ConfigProvider.layerAdd(
        ConfigProvider.make((path) =>
          path.length === 1 && path[0] === fleetSnapshotPath
            ? provider.load(path)
            : defaults.load(path)
        )
      );
      const restricted = yield* personalEvidenceOnly.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider)
      );
      return ownFleet === undefined && !restricted
        ? Layer.merge(
            config,
            Layer.succeed(FleetMaxAgeSeconds, Number.POSITIVE_INFINITY)
          )
        : config;
    })
  );
