// Domain types for the deterministic Gmail triage pipeline: the shapes the
// Gmail transports return, the classifier's answers, the guard's plan and
// the prediction-log rows. These mirror the Python scripts in
// email-classifier-local exactly; field names and nullability follow the
// JSON those scripts emit so fixtures stay interchangeable.
import { Data, Effect, Schema } from "effect";

// ------------------------------------------------------------- classifier

// One message as fetched from Gmail metadata: id, From/Subject headers,
// snippet and the label list. Snippet and labelIds ride the pipeline so
// the guard can match protected classes and verification can compare
// original labels; neither is ever logged.
export const GmailMessage = Schema.Struct({
  from: Schema.String,
  id: Schema.String,
  labelIds: Schema.Array(Schema.String),
  snippet: Schema.String,
  subject: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
});
export type GmailMessage = typeof GmailMessage.Type;

// Per-class probabilities as returned by /predict. The guard reads
// archive and respond; mark-read rides along for the log.
export const Probabilities = Schema.Record(Schema.String, Schema.Finite);

// One classify.py-style stdout entry. `failed` rows carry nulls, stay in
// the inbox and are never logged. Every field is optional the way
// entry.get(...) is optional in the Python guard, so hand-written and
// recorded fixtures decode without ceremony.
export const PredictionRow = Schema.Struct({
  confidence: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  degraded: Schema.optionalKey(Schema.Boolean),
  failed: Schema.optionalKey(Schema.Boolean),
  from: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  model_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
  predicted: Schema.optionalKey(Schema.NullOr(Schema.String)),
  probabilities: Schema.optionalKey(Schema.NullOr(Probabilities)),
  skipped: Schema.optionalKey(Schema.Boolean),
  snippet: Schema.optionalKey(Schema.String),
  subject: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
});
export type PredictionRow = typeof PredictionRow.Type;

// classify.py's stdout object. The degraded shape carries a reason and no
// predictions; the healthy shape carries per-row model versions.
export const ClassifyOutput = Schema.Struct({
  count: Schema.optionalKey(Schema.Int),
  degraded: Schema.optionalKey(Schema.Boolean),
  model_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ok: Schema.Boolean,
  predictions: Schema.Array(Schema.Unknown),
  reason: Schema.optionalKey(Schema.String),
});
export type ClassifyOutput = typeof ClassifyOutput.Type;

// ------------------------------------------------------------------ guard

export type Gate =
  | "neural"
  | "mixed"
  | "classical_fallback"
  | "no_predictions"
  | "degraded";

// One row of the guard's plan. Qualifying rows carry no reason; skipped
// and deferred rows do.
export interface PlanRow {
  readonly from: string;
  readonly id: string;
  readonly model_version: string | null;
  readonly p_archive: number | null;
  readonly p_respond: number | null;
  readonly predicted: string | null;
  readonly reason?: string;
  readonly subject: string;
}

export interface PlanWrite {
  readonly keep: readonly string[];
  readonly removeLabelIds: readonly string[];
}

export interface Plan {
  readonly briefing_note: string | null;
  readonly cap: number;
  readonly deferred_over_cap?: readonly PlanRow[];
  readonly gate: Gate;
  readonly model_version: string | null;
  readonly ok: true;
  readonly qualifying: readonly PlanRow[];
  readonly skipped: readonly PlanRow[];
  readonly total: number;
  readonly write: PlanWrite;
}

// A verified archive row: a qualifying plan row plus the confidence from
// the classify output and the readback-verification verdict.
export interface VerifiedRow extends PlanRow {
  readonly confidence: number | null;
  readonly verified: true;
}

// ------------------------------------------------------------------- logs

// A scored prediction as classify.py logs it: the feedback loop a future
// retrain reconciles against what actually happened to the mail.
export interface PredictionLogRow {
  readonly confidence: number | null;
  readonly from: string;
  readonly message_id: string;
  readonly model_version: string | null;
  readonly predicted: string;
  readonly subject: string;
  readonly ts: string;
}

// A verified auto-archive as auto_archive.py logs it. Snippets are never
// logged; the write form records exactly what happened to the message.
export interface AutoArchiveLogRow extends PredictionLogRow {
  readonly auto_archive: true;
  readonly p_archive: number | null;
  readonly p_respond: number | null;
  readonly verified: true;
  readonly write: "remove_INBOX_keep_UNREAD";
}

export type LogRow = AutoArchiveLogRow | PredictionLogRow;

// ------------------------------------------------------------------ state

// triage-state.json: the degradation streak and the once-per-outage
// escalation latch.
export interface RunState {
  readonly degraded_streak: number;
  readonly escalated: boolean;
  readonly last_gate: string | null;
  readonly last_run: string | null;
}

export const initialRunState: RunState = {
  degraded_streak: 0,
  escalated: false,
  last_gate: null,
  last_run: null,
};

export interface VerificationFailure {
  readonly id: string;
  readonly problem:
    | "readback_missing"
    | "readback_error"
    | "inbox_present"
    | "unread_lost";
}

export interface RunSummary {
  readonly archived: number;
  readonly gate: Gate;
  readonly listed: number;
  readonly model_version: string | null;
  readonly query: string;
  readonly run_dir: string;
  readonly scored: number;
  readonly skipped: Record<string, number>;
  readonly ts: string;
  readonly verification_failures: readonly VerificationFailure[];
}

// ------------------------------------------------------------- timestamps

const pad = (value: number, width = 2): string =>
  String(value).padStart(width, "0");

// Local-timezone ISO with seconds precision, matching Python's
// datetime.now().astimezone().isoformat(timespec="seconds"): the shape
// the Mac-side predictions.jsonl already carries.
export const localIsoSeconds = (millis: number): string => {
  const date = new Date(millis);
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const zone = `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day}T${clock}${zone}`;
};

// The run-dir stamp: triage-YYYYMMDD-HHMMSS in local time.
export const runStamp = (millis: number): string => {
  const date = new Date(millis);
  const day = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${day}-${clock}`;
};

// ------------------------------------------------------------------ errors

// One tagged error for the whole pipeline, split by kind the way the
// Python driver splits GmailError from RuntimeError: "gmail" failures
// come from a transport, "pipeline" failures from the orchestration
// itself. A declined write (mismatched elicitation echo) is a gmail
// failure that must never be retried.
export class TriageError extends Data.TaggedError("TriageError")<{
  readonly auth?: boolean;
  readonly declined?: boolean;
  readonly kind: "gmail" | "pipeline";
  readonly message: string;
  readonly scope?: boolean;
  readonly status?: number;
}> {}

export const gmailFailure = (
  message: string,
  options?: {
    readonly auth?: boolean;
    readonly declined?: boolean;
    readonly scope?: boolean;
    readonly status?: number;
  }
): TriageError =>
  new TriageError({
    kind: "gmail",
    message,
    ...(options?.auth === true ? { auth: true } : {}),
    ...(options?.declined === true ? { declined: true } : {}),
    ...(options?.scope === true ? { scope: true } : {}),
    ...(options?.status === undefined ? {} : { status: options.status }),
  });

export const pipelineFailure = (message: string): TriageError =>
  new TriageError({ kind: "pipeline", message });

// ------------------------------------------------------------ service faces

// The classifier's face: the concrete tag lives beside its layer in
// classifier.ts; the LogSink tag lives in log.ts and the GmailTransport
// tag in gmail/transport.ts.
export interface ClassifierService {
  // Score a batch. Degradation is a healthy answer ({ok: false,
  // degraded: true}), not a failure: the pipeline then writes nothing.
  // A failed log sink is a real failure, matching the Python driver.
  readonly classify: (
    messages: readonly GmailMessage[]
  ) => Effect.Effect<ClassifyOutput, TriageError>;
}

export interface LogSinkService {
  readonly append: (
    rows: readonly LogRow[]
  ) => Effect.Effect<void, TriageError>;
}

// Decode a classify-output fixture (or recorded classify.py stdout) into
// the typed shape the guard consumes.
export const decodeClassifyOutput = (
  input: unknown
): Effect.Effect<ClassifyOutput, TriageError> =>
  Schema.decodeUnknownEffect(ClassifyOutput)(input).pipe(
    Effect.mapError((issue) =>
      pipelineFailure(
        `classify output is not the expected shape: ${String(issue)}`
      )
    )
  );
