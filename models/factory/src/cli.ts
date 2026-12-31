// Deterministic opt-in CLI for private email outcome reconciliation and shadow
// evaluation. Independent of any agent/model quota.
//
// Default mode is local no-network dry-run (--dry-run).
// Live mode requires BOTH --live AND MODEL_FACTORY_OPT_IN=true plus explicit
// DATABASE_URL and read-only Gmail OAuth credentials.
import { createHash } from "node:crypto";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { layerConfig as postgresLayerConfig } from "@homelab/pg/live";
import {
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";
import { FetchHttpClient } from "effect/http";

import {
  noOpDryRunHistory,
  ReconciliationConfigError,
  runEmailReconciliation,
  scopeKeyForSource,
} from "./email-reconciliation.ts";
import type {
  EmailReconciliationConfig,
  EmailReconciliationResult,
} from "./email-reconciliation.ts";
import {
  makeGmailInboxHistory,
  OAuthReadOnlyMailTransport,
} from "./gmail-history.ts";
import { InboxHistory } from "./reconcile.ts";
import {
  GMAIL_HISTORY_ID_PATTERN,
  InMemoryReconciliationStateStore,
  PostgresReconciliationStateStore,
  ReconciliationStateStore,
} from "./reconciliation-store.ts";
import {
  admitDedicatedPersonalSource,
  SourceProvenanceError,
  SourceProvenanceSchema,
} from "./source-provenance.ts";
import type { AdmittedPersonalSource } from "./source-provenance.ts";
import { InMemoryOutcomeStore, PostgresOutcomeStore } from "./store.ts";

const flagValue = (
  argv: readonly string[],
  name: string
): string | undefined => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};

const switchFlags = new Set(["--dry-run", "--live", "--print-json"]);
const valueFlags = new Set([
  "--as-of",
  "--batch-size",
  "--candidate-artifact-id",
  "--current-artifact-id",
  "--cursor-key",
  "--from",
  "--gmail-history-id",
  "--horizon-days",
  "--input",
  "--run-id",
  "--source-corpus",
  "--source-established-at",
  "--source-established-by",
  "--source-id",
  "--source-isolation",
  "--source-scope",
]);

const invalidArguments = (message: string) =>
  new ReconciliationConfigError({ code: "invalid-config", message });

const parseAsOf = (raw: string | undefined): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  let parsed = Number.NaN;
  if (/^\d+$/u.test(raw)) {
    parsed = Number(raw);
  } else if (/^\d{4}-\d{2}-\d{2}(?:T.+)?$/u.test(raw)) {
    const day = raw.slice(0, 10);
    if (new Date(`${day}T00:00:00.000Z`).toJSON()?.slice(0, 10) === day) {
      parsed = Date.parse(raw);
    }
  }
  return Number.isSafeInteger(parsed) &&
    parsed >= 0 &&
    parsed <= 8_640_000_000_000_000
    ? parsed
    : undefined;
};

const parseOptionalInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !/^\d+$/u.test(raw)) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const invalidFlagValue = (flag: string, value: string): string | undefined => {
  if (flag === "--batch-size" || flag === "--horizon-days") {
    return (parseOptionalInt(value) ?? 0) < 1
      ? `${flag} must be a positive safe integer`
      : undefined;
  }
  if (flag === "--as-of" && parseAsOf(value) === undefined) {
    return "--as-of must be a valid date or epoch milliseconds";
  }
  if (flag === "--from" && parseOptionalInt(value) === undefined) {
    return "--from must be a non-negative safe integer";
  }
  if (flag === "--gmail-history-id" && !GMAIL_HISTORY_ID_PATTERN.test(value)) {
    return "--gmail-history-id must be a positive integer";
  }
  return undefined;
};

const validateArguments = Effect.fnUntraced(function* validateArguments(
  argv: readonly string[]
) {
  const seen = new Set<string>();
  const args = argv.values();
  for (const flag of args) {
    if (!switchFlags.has(flag) && !valueFlags.has(flag)) {
      return yield* invalidArguments("Unrecognized reconciliation argument");
    }
    if (seen.has(flag)) {
      return yield* invalidArguments(`Duplicate flag ${flag}`);
    }
    seen.add(flag);
    if (valueFlags.has(flag)) {
      const { value } = args.next();
      if (value === undefined || value === "" || value.startsWith("--")) {
        return yield* invalidArguments(`Expected a value for ${flag}`);
      }
      const invalid = invalidFlagValue(flag, value);
      if (invalid !== undefined) {
        return yield* invalidArguments(invalid);
      }
    }
  }
  if (seen.has("--dry-run") && seen.has("--live")) {
    return yield* invalidArguments(
      "--dry-run and --live are mutually exclusive"
    );
  }
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const resolveCliSourceProvenance = (argv: readonly string[]) =>
  Effect.gen(function* readProvenance() {
    const sourceId =
      flagValue(argv, "--source-id") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_ID").pipe(
        Config.withDefault("")
      ));
    const scope =
      flagValue(argv, "--source-scope") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_SCOPE").pipe(
        Config.withDefault("")
      ));
    const corpusKind =
      flagValue(argv, "--source-corpus") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_CORPUS").pipe(
        Config.withDefault("")
      ));
    const isolationStatus =
      flagValue(argv, "--source-isolation") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_ISOLATION").pipe(
        Config.withDefault("")
      ));
    const establishedBy =
      flagValue(argv, "--source-established-by") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_ESTABLISHED_BY").pipe(
        Config.withDefault("")
      ));
    const establishedAtRaw =
      flagValue(argv, "--source-established-at") ??
      (yield* Config.String("MODEL_FACTORY_SOURCE_ESTABLISHED_AT").pipe(
        Config.withDefault("")
      ));

    if (
      sourceId === "" &&
      scope === "" &&
      corpusKind === "" &&
      isolationStatus === ""
    ) {
      return yield* admitDedicatedPersonalSource(null);
    }

    const trimmedEstablishedBy = establishedBy.trim();
    const trimmedEstablishedAt = establishedAtRaw.trim();
    const parsedEstablishedAt = /^\d+$/u.test(trimmedEstablishedAt)
      ? Number(trimmedEstablishedAt)
      : Number.NaN;

    if (
      trimmedEstablishedBy === "" ||
      !Number.isSafeInteger(parsedEstablishedAt) ||
      parsedEstablishedAt <= 0
    ) {
      return yield* new SourceProvenanceError({
        code: "unverified-isolation",
        message:
          "Refusing reconciliation: --source-established-by and positive integer --source-established-at are required",
      });
    }

    const decoded = yield* Schema.decodeUnknownEffect(SourceProvenanceSchema)({
      corpusKind: corpusKind === "" ? "unknown" : corpusKind,
      establishedAt: parsedEstablishedAt,
      establishedBy: trimmedEstablishedBy,
      isolationStatus: isolationStatus === "" ? "unverified" : isolationStatus,
      scope: scope === "" ? "unknown" : scope,
      sourceId,
    });
    return yield* admitDedicatedPersonalSource(decoded);
  });

const buildCliConfig = (
  argv: readonly string[],
  mode: "dry-run" | "live",
  optIn: boolean,
  sourceProvenance: AdmittedPersonalSource,
  inputPath: string | undefined,
  inputJsonl: string | undefined,
  startHistoryId: string
): EmailReconciliationConfig => {
  const horizonDays = parseOptionalInt(flagValue(argv, "--horizon-days"));
  const maxBatchSize = parseOptionalInt(flagValue(argv, "--batch-size"));
  const asOf = parseAsOf(flagValue(argv, "--as-of"));
  const from = parseOptionalInt(flagValue(argv, "--from"));
  const currentArtifactId = flagValue(argv, "--current-artifact-id");
  const candidateArtifactId = flagValue(argv, "--candidate-artifact-id");
  const explicitCursorKey = flagValue(argv, "--cursor-key");
  const cursorKey =
    explicitCursorKey ??
    (inputPath === undefined
      ? undefined
      : `email-classifier:${sourceProvenance.sourceId}:input:${createHash("sha256").update(path.resolve(inputPath)).digest("hex").slice(0, 12)}`);
  const runId = flagValue(argv, "--run-id");

  return {
    ...(asOf === undefined ? {} : { asOf }),
    ...(candidateArtifactId === undefined ? {} : { candidateArtifactId }),
    ...(currentArtifactId === undefined ? {} : { currentArtifactId }),
    ...(cursorKey === undefined ? {} : { cursorKey }),
    ...(from === undefined ? {} : { from }),
    ...(startHistoryId === "" ? {} : { gmailHistoryId: startHistoryId }),
    ...(horizonDays === undefined ? {} : { horizonDays }),
    ...(inputJsonl === undefined ? {} : { inputJsonl }),
    ...(maxBatchSize === undefined ? {} : { maxBatchSize }),
    mode,
    optIn,
    ...(runId === undefined ? {} : { runId }),
    sourceProvenance,
  };
};

const formatResultLine = (
  argv: readonly string[],
  result: EmailReconciliationResult
): string => {
  if (argv.includes("--print-json")) {
    return encodeJson(result.aggregate);
  }
  const confirmed = result.aggregate?.outcomes.confirmedTotal ?? 0;
  return result.mode === "dry-run"
    ? `email-reconcile dry-run ok: run=${result.runId} eligible=${result.aggregate?.coverage.eligiblePredictions ?? 0} confirmed=${confirmed} pending=${result.aggregate?.coverage.pendingCount ?? 0} proxy=${result.aggregate?.outcomes.proxyAutoArchived ?? 0}`
    : `email-reconcile live ${result.status}: run=${result.runId} imported=${result.importedPredictions} confirmed=${confirmed}`;
};

export const runCli = (argv: readonly string[]) =>
  Effect.gen(function* runEmailReconcileCli() {
    yield* validateArguments(argv);
    const mode = argv.includes("--live")
      ? ("live" as const)
      : ("dry-run" as const);
    const optInEnv = yield* Config.String("MODEL_FACTORY_OPT_IN").pipe(
      Config.withDefault("false")
    );
    const optIn = optInEnv === "true";

    if (mode === "live" && !optIn) {
      return yield* new ReconciliationConfigError({
        code: "opt-in-required",
        message:
          "Refusing --live without MODEL_FACTORY_OPT_IN=true (use --dry-run for local dry-run)",
      });
    }

    // Establish dedicated personal-only source provenance BEFORE reading any
    // input file or constructing DB/Gmail transports (#993).
    const admittedSource = yield* resolveCliSourceProvenance(argv);

    const inputPath = flagValue(argv, "--input");
    const fs = yield* FileSystem.FileSystem;
    const inputJsonl =
      inputPath === undefined ? undefined : yield* fs.readFileString(inputPath);
    const explicitHistoryFlag = flagValue(argv, "--gmail-history-id");
    const configuredHistoryId =
      explicitHistoryFlag === undefined
        ? yield* Config.option(Config.String("GMAIL_START_HISTORY_ID"))
        : Option.none();
    if (
      Option.isSome(configuredHistoryId) &&
      !GMAIL_HISTORY_ID_PATTERN.test(configuredHistoryId.value)
    ) {
      return yield* invalidArguments(
        "GMAIL_START_HISTORY_ID must be a positive integer"
      );
    }
    const envHistoryId = Option.getOrElse(configuredHistoryId, () => "");
    const startHistoryId = explicitHistoryFlag ?? envHistoryId;
    const config = buildCliConfig(
      argv,
      mode,
      optIn,
      admittedSource,
      inputPath,
      inputJsonl,
      startHistoryId
    );

    if (mode === "dry-run") {
      const dryLayers = Layer.mergeAll(
        InMemoryOutcomeStore,
        InMemoryReconciliationStateStore,
        Layer.effect(InboxHistory, noOpDryRunHistory)
      );
      const result = yield* runEmailReconciliation(config).pipe(
        Effect.provide(dryLayers)
      );
      yield* Console.log(formatResultLine(argv, result));
      return 0;
    }

    const pgLayer = postgresLayerConfig();
    const transportLayer = OAuthReadOnlyMailTransport.pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })
      )
    );
    const now = config.asOf ?? Date.now();
    const liveBaseLayers = Layer.mergeAll(
      PostgresOutcomeStore,
      PostgresReconciliationStateStore
    ).pipe(Layer.provide(pgLayer));

    const result = yield* Effect.gen(function* runLiveWithStoredCursor() {
      const stateStore = yield* ReconciliationStateStore;
      const existing = yield* stateStore.getCursor(
        "email-classifier",
        scopeKeyForSource(
          config.cursorKey ?? "email-classifier:default",
          admittedSource.sourceId
        )
      );
      const storedHistoryId = existing?.gmailHistoryId;
      const effectiveStartHistoryId =
        explicitHistoryFlag ??
        (typeof storedHistoryId === "string" &&
        GMAIL_HISTORY_ID_PATTERN.test(storedHistoryId)
          ? storedHistoryId
          : envHistoryId);
      const historyAdapter = yield* makeGmailInboxHistory({
        coverage: {
          coveredFrom: config.from ?? Math.max(0, now - 30 * 24 * 3_600_000),
          coveredThrough: now,
        },
        sourceProvenance: admittedSource,
        startHistoryId: effectiveStartHistoryId,
      });
      return yield* runEmailReconciliation(config, {
        getLatestGmailHistoryId: historyAdapter.latestHistoryId,
      }).pipe(Effect.provideService(InboxHistory, historyAdapter.service));
    }).pipe(Effect.provide(Layer.mergeAll(liveBaseLayers, transportLayer)));
    yield* Console.log(formatResultLine(argv, result));
    return 0;
  });

if (import.meta.main) {
  runCli(process.argv.slice(2)).pipe(
    Effect.provide(NodeServices.layer),
    Effect.match({
      onFailure: (error) => ({ code: 1, error: String(error) }),
      onSuccess: (code) => ({ code, error: null }),
    }),
    Effect.tap(({ code, error }) =>
      Effect.gen(function* finish() {
        if (error !== null) {
          yield* Console.error(`email-reconcile failed: ${error}`);
        }
        process.exitCode = code;
      })
    ),
    NodeRuntime.runMain
  );
}
