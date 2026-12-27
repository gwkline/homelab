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
import { Config, Console, Effect, FileSystem, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import {
  noOpDryRunHistory,
  ReconciliationConfigError,
  runEmailReconciliation,
} from "./email-reconciliation.ts";
import type {
  EmailReconciliationConfig,
  EmailReconciliationResult,
} from "./email-reconciliation.ts";
import {
  GmailInboxHistoryLive,
  OAuthReadOnlyMailTransport,
} from "./gmail-history.ts";
import { InboxHistory } from "./reconcile.ts";
import {
  InMemoryReconciliationStateStore,
  PostgresReconciliationStateStore,
} from "./reconciliation-store.ts";
import { InMemoryOutcomeStore, PostgresOutcomeStore } from "./store.ts";

const flagValue = (
  argv: readonly string[],
  name: string
): string | undefined => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};

const parseOptionalInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Math.trunc(Number(raw));
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const buildCliConfig = (
  argv: readonly string[],
  mode: "dry-run" | "live",
  optIn: boolean,
  inputPath: string | undefined,
  inputJsonl: string | undefined,
  startHistoryId: string
): EmailReconciliationConfig => {
  const horizonDays = parseOptionalInt(flagValue(argv, "--horizon-days"));
  const maxBatchSize = parseOptionalInt(flagValue(argv, "--batch-size"));
  const asOf = parseOptionalInt(flagValue(argv, "--as-of"));
  const from = parseOptionalInt(flagValue(argv, "--from"));
  const currentArtifactId = flagValue(argv, "--current-artifact-id");
  const candidateArtifactId = flagValue(argv, "--candidate-artifact-id");
  const explicitCursorKey = flagValue(argv, "--cursor-key");
  const cursorKey =
    explicitCursorKey ??
    (inputPath === undefined
      ? undefined
      : `email-classifier:input:${createHash("sha256").update(path.resolve(inputPath)).digest("hex").slice(0, 12)}`);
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
    ? `email-reconcile dry-run ok: run=${result.runId} confirmed=${confirmed} pending=${result.aggregate?.coverage.pendingCount ?? 0} proxy=${result.aggregate?.outcomes.proxyAutoArchived ?? 0}`
    : `email-reconcile live ${result.status}: run=${result.runId} imported=${result.importedPredictions} confirmed=${confirmed}`;
};

export const runCli = (argv: readonly string[]) =>
  Effect.gen(function* runEmailReconcileCli() {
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

    const inputPath = flagValue(argv, "--input");
    const fs = yield* FileSystem.FileSystem;
    const inputJsonl =
      inputPath === undefined ? undefined : yield* fs.readFileString(inputPath);
    const startHistoryId =
      flagValue(argv, "--gmail-history-id") ??
      (yield* Config.String("GMAIL_START_HISTORY_ID").pipe(
        Config.withDefault("")
      ));
    const config = buildCliConfig(
      argv,
      mode,
      optIn,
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
    const historyLayer = GmailInboxHistoryLive({
      coverage: {
        coveredFrom: config.from ?? Math.max(0, now - 30 * 24 * 3_600_000),
        coveredThrough: now,
      },
      startHistoryId,
    }).pipe(Layer.provide(transportLayer));

    const liveLayers = Layer.mergeAll(
      PostgresOutcomeStore,
      PostgresReconciliationStateStore,
      historyLayer
    ).pipe(Layer.provide(pgLayer));

    const result = yield* runEmailReconciliation(config).pipe(
      Effect.provide(liveLayers)
    );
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
