import { fileURLToPath } from "node:url";

import { Config, ConfigProvider, Schema } from "effect";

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
const fleetSnapshotDefaults = ConfigProvider.fromUnknown({
  // The checked-in fixtures are synthetic and predate the personal scope.
  CONSOLE_PERSONAL_EVIDENCE_ONLY: "false",
  [fleetSnapshotPath]: fileURLToPath(
    new URL("../../fixtures/fleet-snapshot.json", import.meta.url)
  ),
});

export const devFleetDefaults = (env?: Record<string, string>) => {
  const provider = ConfigProvider.fromEnv({
    env,
    preserveEmptyStrings: true,
  }).pipe(ConfigProvider.orElse(fleetSnapshotDefaults));
  return ConfigProvider.layerAdd(
    ConfigProvider.make((path) =>
      path.length === 1 && path[0] === fleetSnapshotPath
        ? provider.load(path)
        : fleetSnapshotDefaults.load(path)
    )
  );
};
