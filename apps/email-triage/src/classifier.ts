// Batch email-action classifier client — a port of
// email-classifier-local/predictions/classify.py.
//
// SUGGESTION MODE ONLY: this module never archives, marks, deletes or
// sends anything. It scores messages and logs predictions; eligibility
// is decided entirely by the guard, never here.
//
// The health probe swaps the predict URL's last segment for /healthz.
// Unreachable or slow -> a degraded answer and NOTHING is logged. A
// failed or slow message degrades that message only (failed: true,
// predicted: null) and is not logged: it simply stays in the inbox.
// Worker count defaults to 1 on purpose: the fp32 neural rides a
// 7Gi-limited pod and a concurrent burst OOM-killed it mid-batch.
import { Clock, Config, Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type {
  ClassifyOutput,
  ClassifierService,
  GmailMessage,
  PredictionLogRow,
  PredictionRow,
  TriageError,
} from "./domain.ts";
import { localIsoSeconds } from "./domain.ts";
import { LogSink } from "./log.ts";

// In-cluster service DNS; the Mac overrides CLASSIFIER_URL with the
// tailnet predict URL.
const DEFAULT_CLASSIFIER_URL =
  "http://email-classifier.email-agent.svc.cluster.local/predict";

const DEFAULT_TIMEOUT_SECONDS = 8;
const DEFAULT_BUDGET_SECONDS = 90;
const DEFAULT_WORKERS = 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Raw JSON from an untrusted body: parse in the error channel, the repo's
// decode-boundary idiom.
const decodeJsonText = (bodyText: string) =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(bodyText);

// The un-scored row: failed true, predicted null, never logged, stays
// in the inbox.
const blankRow = (message: GmailMessage): PredictionRow => ({
  confidence: null,
  failed: true,
  from: message.from,
  id: message.id,
  labelIds: message.labelIds,
  model_version: null,
  predicted: null,
  probabilities: null,
  snippet: message.snippet,
  subject: message.subject,
});

const degraded = (reason: string): ClassifyOutput => ({
  degraded: true,
  ok: false,
  predictions: [],
  reason,
});

export class Classifier extends Context.Service<
  Classifier,
  ClassifierService
>()("homelab/email-triage/Classifier") {}

const classifierLayer = (serial: boolean) =>
  Layer.effect(
    Classifier,
    Effect.gen(function* buildClassifier() {
      const url = yield* Config.String("CLASSIFIER_URL").pipe(
        Config.withDefault(DEFAULT_CLASSIFIER_URL)
      );
      const timeoutSeconds = yield* Config.Number(
        "EMAIL_CLASSIFIER_TIMEOUT"
      ).pipe(Config.withDefault(DEFAULT_TIMEOUT_SECONDS));
      const budgetSeconds = yield* Config.Number(
        "EMAIL_CLASSIFIER_BUDGET"
      ).pipe(Config.withDefault(DEFAULT_BUDGET_SECONDS));
      const workers = yield* Config.Number("EMAIL_CLASSIFIER_WORKERS").pipe(
        Config.withDefault(DEFAULT_WORKERS)
      );
      const http = yield* HttpClient.HttpClient;
      const sink = yield* LogSink;

      const healthUrl = `${url.slice(0, url.lastIndexOf("/"))}/healthz`;

      // Health-probe GET {base}/healthz with a hard timeout. Unreachable
      // or slow -> null and the whole run degrades.
      const probe: Effect.Effect<string | null> = Effect.gen(
        function* probeClassifier() {
          const response = yield* http
            .execute(HttpClientRequest.make("GET")(healthUrl))
            .pipe(
              Effect.timeout(`${timeoutSeconds} seconds`),
              Effect.orElseSucceed(() => null)
            );
          if (response === null || response.status !== 200) {
            return null;
          }
          const bodyText = yield* response.text.pipe(
            Effect.orElseSucceed(() => "")
          );
          const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
            Effect.orElseSucceed(() => null)
          );
          if (!isRecord(parsed) || parsed.ok !== true) {
            return null;
          }
          return typeof parsed.model_version === "string"
            ? parsed.model_version
            : "";
        }
      );

      // POST one message; the API's Prediction, or null on any failure.
      const scoreOne = (
        message: GmailMessage
      ): Effect.Effect<Record<string, unknown> | null> =>
        Effect.gen(function* predictOne() {
          const base = HttpClientRequest.make("POST")(url).pipe(
            HttpClientRequest.setHeaders({ "content-type": "application/json" })
          );
          const request = yield* HttpClientRequest.bodyJson(base, {
            from: message.from,
            snippet: message.snippet,
            subject: message.subject,
          }).pipe(Effect.orElseSucceed(() => null));
          if (request === null) {
            return null;
          }
          const response = yield* http.execute(request).pipe(
            Effect.timeout(`${timeoutSeconds} seconds`),
            Effect.orElseSucceed(() => null)
          );
          if (response === null || response.status !== 200) {
            return null;
          }
          const bodyText = yield* response.text.pipe(
            Effect.orElseSucceed(() => "")
          );
          const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
            Effect.orElseSucceed(() => null)
          );
          return isRecord(parsed) ? parsed : null;
        });

      const classify = (
        messages: readonly GmailMessage[]
      ): Effect.Effect<ClassifyOutput, TriageError> =>
        Effect.gen(function* classifyBatch() {
          const usable = messages.filter((message) => message.id !== "");
          if (usable.length === 0) {
            return {
              count: 0,
              degraded: false,
              model_version: null,
              ok: true,
              predictions: [],
            } satisfies ClassifyOutput;
          }

          const version = yield* probe;
          if (version === null) {
            return degraded(
              `classifier unreachable or slower than ${timeoutSeconds}s at ${url}`
            );
          }

          const start = yield* Clock.currentTimeMillis;
          const deadline = start + (serial ? 90 : budgetSeconds) * 1000;

          const score = Effect.fnUntraced(function* score(
            message: GmailMessage
          ) {
            const now = yield* Clock.currentTimeMillis;
            if (now >= deadline) {
              // budget blown: the unscored message degrades individually
              return blankRow(message);
            }
            const pred = yield* scoreOne(message);
            if (
              pred === null ||
              typeof pred.label !== "string" ||
              pred.label === "" ||
              pred.degraded === true ||
              (serial &&
                (pred.skipped === true ||
                  ("id" in pred && pred.id !== message.id) ||
                  ("threadId" in pred &&
                    pred.threadId !== message.threadId))) ||
              typeof pred.model_version !== "string" ||
              !isRecord(pred.probabilities) ||
              Object.values(pred.probabilities).some(
                (value) => typeof value !== "number"
              )
            ) {
              return blankRow(message);
            }
            const probabilities = isRecord(pred.probabilities)
              ? pred.probabilities
              : null;
            const confidenceValue = probabilities?.[pred.label];
            const confidence =
              typeof confidenceValue === "number" ? confidenceValue : null;
            let numericProbabilities: Record<string, number> | null = null;
            if (probabilities !== null) {
              numericProbabilities = Object.fromEntries(
                Object.entries(probabilities).filter(
                  (candidate): candidate is [string, number] =>
                    typeof candidate[1] === "number"
                )
              );
            }
            const entry: PredictionRow = {
              confidence,
              failed: false,
              from: message.from,
              id: message.id,
              labelIds: message.labelIds,
              model_version: pred.model_version,
              predicted: pred.label,
              probabilities: numericProbabilities,
              snippet: message.snippet,
              subject: message.subject,
              ...(message.threadId === undefined
                ? {}
                : { threadId: message.threadId }),
            };
            return entry;
          });

          const predictions = yield* Effect.forEach(usable, score, {
            concurrency: serial ? 1 : Math.max(1, workers),
          });

          // Every scored message gets one log row (message id, predicted
          // action, confidence, model version, timestamp); failed rows are
          // never logged.
          const ts = localIsoSeconds(yield* Clock.currentTimeMillis);
          const logged: PredictionLogRow[] = [];
          for (const row of predictions) {
            if (
              row.failed !== false ||
              row.predicted === null ||
              row.predicted === undefined
            ) {
              continue;
            }
            logged.push({
              confidence: row.confidence ?? null,
              from: row.from ?? "",
              message_id: row.id ?? "",
              model_version: row.model_version ?? null,
              predicted: row.predicted,
              subject: row.subject ?? "",
              ts,
            });
          }
          yield* sink.append(logged);

          let outputVersion = version;
          if (outputVersion === "" && logged.length > 0) {
            outputVersion = logged[0]?.model_version ?? "";
          }
          return {
            count: predictions.length,
            degraded: false,
            model_version: outputVersion,
            ok: true,
            predictions,
          } satisfies ClassifyOutput;
        });

      return { classify };
    })
  );
export const ClassifierLive = classifierLayer(false);
export const SerialClassifierLive = classifierLayer(true);
