// Deterministic Gmail triage: classify inbox -> guarded auto-archive.
// A port of email-classifier-local/predictions/triage.py.
//
// Composes the pipeline pieces with NO LLM in the loop:
//
//   Gmail transport    -> unread-inbox batch (ids + metadata)
//   classifier         -> action predictions
//   guard plan          -> Gavin's 2026-11-21 authority, all guards
//   ONE batchModify    -> removeLabelIds ["INBOX"] ONLY, UNREAD kept
//   per-id readback    -> verification BEFORE any log row
//   log sink           -> prediction-log rows for the retrain loop
//
// Graceful paths (classifier degraded, no qualifying mail, empty inbox,
// a skipped lock) are NOT failures and exit 0. Write, verification and
// pipeline errors ARE failures (exit 1 -> cron failure ping). A
// classifier outage escalates ONCE after DEGRADED_STREAK_ESCALATE
// consecutive degraded runs, then stays quiet until recovery.
//
// Single-consumer lock: two concurrent Gmail consumers trip quota 403s,
// so .triage.lock refuses overlapping runs and breaks a lock older than
// LOCK_STALE_S. Run artifacts land in RUNS_DIR/triage-<ts>/, state in
// RUNS_DIR/triage-state.json.
import {
  Clock,
  Console,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
} from "effect";

import { Classifier } from "./classifier.ts";
import type {
  ClassifyOutput,
  GmailMessage,
  LogRow,
  Plan,
  PlanRow,
  RunState,
  RunSummary,
  TriageError,
  VerifiedRow,
  VerificationFailure,
} from "./domain.ts";
import {
  gmailFailure,
  initialRunState,
  localIsoSeconds,
  pipelineFailure,
  runStamp,
} from "./domain.ts";
import { GmailTransport } from "./gmail/transport.ts";
import type { LabelsReadback } from "./gmail/transport.ts";
import {
  autoArchiveLogRows,
  isPredictionRow,
  plan as guardPlan,
} from "./guard.ts";
import { LogSink } from "./log.ts";

// Gates under which auto-archive may proceed.
const OK_GATES: ReadonlySet<string> = new Set(["neural", "mixed"]);

export interface TriageOptions {
  /** max auto-archives per run (the guard's cap). */
  readonly cap: number;
  /** consecutive degraded runs before the once-per-outage escalation. */
  readonly degradedStreakEscalate: number;
  /** stop after the plan without mailbox writes. */
  readonly dryRun: boolean;
  /** backoff seconds between Gmail retries. */
  readonly gmailBackoffSeconds: number;
  /** attempts for each Gmail step. */
  readonly gmailRetries: number;
  /** a lock older than this many seconds is broken. */
  readonly lockStaleSeconds: number;
  /** messages classified per run. */
  readonly maxPerRun: number;
  /** executor/REST gets per batched call. */
  readonly metaBatch: number;
  /** pause seconds between metadata batches. */
  readonly metaPauseSeconds: number;
  /** keep message-level run artifacts only on an approved private path. */
  readonly privateArtifacts: boolean;
  /** Gmail query for the unread inbox. */
  readonly query: string;
  /** where run artifacts and triage-state.json live. */
  readonly runsDir: string;
}

const LOCK_FILE = ".triage.lock";
const STATE_FILE = "triage-state.json";

// ------------------------------------------------------------- artifacts

// Pure JSON encoders: hoisted out of Effect code so a malformed value can
// never throw mid-gen, the same boundary extractLogs-style parsers use.
const artifactText = (value: unknown): string =>
  `${JSON.stringify(value, null, 1)}`;

const jsonText = (value: unknown): string => JSON.stringify(value);

// State files are written by this app; parse outside Effect code.
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const skipCountsOf = (rows: readonly PlanRow[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const reason =
      row.reason?.startsWith("flagged:") === true &&
      row.reason !== "flagged:respond" &&
      row.reason !== "flagged:mark-read" &&
      row.reason !== "flagged:None"
        ? "flagged:other"
        : (row.reason ?? "?");
    counts[reason] = (counts[reason] ?? 0) + 1;
  }
  return counts;
};

const dedupeById = (rows: readonly PlanRow[]): readonly PlanRow[] => {
  const seen = new Set<string>();
  const out: PlanRow[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) {
      continue;
    }
    seen.add(row.id);
    out.push(row);
  }
  return out;
};

export const runTriage = (options: TriageOptions) =>
  Effect.gen(function* triage() {
    const fs = yield* FileSystem.FileSystem;
    const transport = yield* GmailTransport;
    const classifier = yield* Classifier;
    const sink = yield* LogSink;

    const lockPath = `${options.runsDir}/${LOCK_FILE}`;
    const statePath = `${options.runsDir}/${STATE_FILE}`;
    const nowIso = Effect.gen(function* nowIso() {
      return localIsoSeconds(yield* Clock.currentTimeMillis);
    });
    const writeArtifact = (path: string, content: unknown) =>
      options.privateArtifacts
        ? fs
            .writeFileString(path, artifactText(content))
            .pipe(
              Effect.mapError((error) =>
                pipelineFailure(`cannot write ${path}: ${error._tag}`)
              )
            )
        : Effect.void;

    // ------------------------------------------------------ state + lock

    const loadState = (): Effect.Effect<RunState> =>
      Effect.gen(function* loadStateFile() {
        const text = yield* fs
          .readFileString(statePath)
          .pipe(Effect.orElseSucceed(() => null));
        if (text === null) {
          return initialRunState;
        }
        const parsed = parseJson(text);
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          return initialRunState;
        }
        const record = parsed as Record<string, unknown>;
        return {
          degraded_streak:
            typeof record.degraded_streak === "number"
              ? record.degraded_streak
              : 0,
          escalated: record.escalated === true,
          last_gate:
            typeof record.last_gate === "string" ? record.last_gate : null,
          last_run:
            typeof record.last_run === "string" ? record.last_run : null,
        };
      });

    const saveState = (state: RunState) =>
      Effect.gen(function* saveStateFile() {
        const tmp = `${options.runsDir}/triage-state.tmp`;
        yield* fs
          .writeFileString(tmp, artifactText(state))
          .pipe(
            Effect.mapError((error) =>
              pipelineFailure(`cannot write state: ${error._tag}`)
            )
          );
        yield* fs
          .rename(tmp, statePath)
          .pipe(
            Effect.mapError((error) =>
              pipelineFailure(`cannot replace state: ${error._tag}`)
            )
          );
      });

    // O_EXCL-style create: writeFileString with flag "wx" fails when the
    // lock exists. A lock older than lockStaleSeconds is broken; a fresh
    // one means another consumer is mid-run.
    const acquireLock = () =>
      Effect.gen(function* acquireLockFile() {
        const { pid } = process;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const created = yield* fs
            .writeFileString(lockPath, `${pid} ${yield* nowIso}`, {
              flag: "wx",
            })
            .pipe(Effect.exit);
          if (Exit.isSuccess(created)) {
            return true;
          }
          const info = yield* fs.stat(lockPath).pipe(Effect.exit);
          if (Exit.isFailure(info)) {
            // the lock vanished between create and stat: retry the create
            continue;
          }
          const now = yield* Clock.currentTimeMillis;
          const modified = Option.getOrUndefined(info.value.mtime);
          const modifiedMs =
            modified instanceof Date ? modified.getTime() : now;
          const ageSeconds = (now - modifiedMs) / 1000;
          if (ageSeconds > options.lockStaleSeconds) {
            yield* fs.remove(lockPath).pipe(Effect.ignore);
            continue;
          }
          return false;
        }
        return false;
      });

    const releaseLock = fs.remove(lockPath).pipe(Effect.ignore);

    yield* fs
      .makeDirectory(options.runsDir, { recursive: true })
      .pipe(
        Effect.mapError((error) =>
          pipelineFailure(
            `cannot create runs dir ${options.runsDir}: ${error._tag}`
          )
        )
      );
    const acquired = yield* acquireLock();
    if (!acquired) {
      yield* Console.log("TRIAGE skipped: previous run still active");
      return 0;
    }

    // ---------------------------------------------------- gmail stepping

    // One Gmail step with quota-flake retries. A declined write (mismatched
    // elicitation echo) is never retried.
    const gmailStep = <A>(
      what: string,
      call: Effect.Effect<A, TriageError>
    ): Effect.Effect<A, TriageError> =>
      Effect.gen(function* step() {
        for (let attempt = 1; ; attempt += 1) {
          const outcome = yield* Effect.match(call, {
            onFailure: (error) => ({ error, ok: false as const }),
            onSuccess: (value) => ({ ok: true as const, value }),
          });
          if (outcome.ok) {
            return outcome.value;
          }
          const { error } = outcome;
          if (error.declined === true) {
            return yield* error;
          }
          if (attempt >= options.gmailRetries) {
            yield* Console.error(
              `${what} failed: retry_exhausted attempts=${attempt}`
            );
            return yield* gmailFailure(
              `${what} failed after ${attempt} attempts`
            );
          }
          yield* Console.log(
            `${what} attempt ${attempt} failed (gmail_error); ` +
              `backing off ${options.gmailBackoffSeconds}s`
          );
          yield* Effect.sleep(
            Duration.millis(options.gmailBackoffSeconds * 1000)
          );
        }
      });

    // metadata/verification readback in batches with a pause between
    // chunks — the pacing that keeps two consumers off the quota edge.
    const batchedRead = (
      ids: readonly string[],
      read: (
        chunk: readonly string[]
      ) => Effect.Effect<readonly LabelsReadback[], TriageError>,
      what: string
    ): Effect.Effect<readonly LabelsReadback[], TriageError> =>
      Effect.gen(function* batched() {
        const out: LabelsReadback[] = [];
        for (let index = 0; index < ids.length; index += options.metaBatch) {
          const chunk = ids.slice(index, index + options.metaBatch);
          out.push(
            ...(yield* gmailStep(
              `${what} batch ${Math.floor(index / options.metaBatch) + 1}`,
              read(chunk)
            ))
          );
          if (index + options.metaBatch < ids.length) {
            yield* Effect.sleep(
              Duration.millis(options.metaPauseSeconds * 1000)
            );
          }
        }
        return out;
      });

    // The per-run phases, each small enough to read on one screen.

    // graceful degradation: no writes, streak escalates once per outage.
    // The Python driver updates this state even on a dry run: it is a
    // health signal, not a write.
    const degradedPhase = (): Effect.Effect<number, TriageError> =>
      Effect.gen(function* degradedRun() {
        let state = yield* loadState();
        state = {
          ...state,
          degraded_streak: state.degraded_streak + 1,
          last_gate: "degraded",
          last_run: yield* nowIso,
        };
        const escalate =
          state.degraded_streak >= options.degradedStreakEscalate &&
          !state.escalated;
        if (escalate) {
          state = { ...state, escalated: true };
        }
        yield* saveState(state);
        yield* Console.log(
          `TRIAGE degraded (classifier_degraded); no writes. streak=${state.degraded_streak}`
        );
        if (escalate) {
          yield* Console.log(
            `TRIAGE ESCALATION: classifier degraded for ${state.degraded_streak} consecutive runs - needs attention`
          );
          return 1;
        }
        return 0;
      });

    // The day-level gate folds into the streak state; a dry run never
    // saves it.
    const applyGateState = (
      gate: string
    ): Effect.Effect<{ escalate: boolean; state: RunState }, TriageError> =>
      Effect.gen(function* gateState() {
        const healthy = OK_GATES.has(gate);
        let state = yield* loadState();
        state = healthy
          ? { ...state, degraded_streak: 0, escalated: false }
          : { ...state, degraded_streak: state.degraded_streak + 1 };
        state = { ...state, last_gate: gate, last_run: yield* nowIso };
        const escalate =
          !healthy &&
          state.degraded_streak >= options.degradedStreakEscalate &&
          !state.escalated;
        if (escalate) {
          state = { ...state, escalated: true };
        }
        if (!options.dryRun) {
          yield* saveState(state);
        }
        return { escalate, state };
      });

    const dryRunPhase = (
      listed: number,
      plan: Plan,
      scored: number,
      skipCounts: Record<string, number>
    ): Effect.Effect<number, TriageError> =>
      Effect.gen(function* dryRun() {
        const rows = dedupeById(plan.qualifying);
        yield* Console.log(
          `TRIAGE dry-run: listed=${listed} scored=${scored} ` +
            `gate=${plan.gate} qualifying=${rows.length} ` +
            `has_note=${plan.briefing_note !== null} skips=${jsonText(skipCounts)}`
        );
        return 0;
      });

    // Per-id readback verification: INBOX gone AND UNREAD preserved
    // against the message's original labels. A 204 batch response is not
    // verification.
    const verifyArchives = (
      archiveIds: readonly string[],
      originals: ReadonlyMap<string, readonly string[]>
    ): Effect.Effect<
      { broken: readonly VerificationFailure[]; verified: readonly string[] },
      TriageError
    > =>
      Effect.gen(function* verify() {
        const readbacks = yield* batchedRead(
          archiveIds,
          (chunk) => transport.labelsFor(chunk),
          "verify"
        );
        const labelsById = new Map(
          readbacks.map((row) => [row.id, row] as const)
        );
        const verified: string[] = [];
        const broken: VerificationFailure[] = [];
        for (const id of archiveIds) {
          const readback = labelsById.get(id);
          if (readback === undefined) {
            broken.push({ id, problem: "readback_missing" });
            continue;
          }
          if (readback.err !== undefined) {
            broken.push({ id, problem: "readback_error" });
            continue;
          }
          const labels = readback.labels ?? [];
          if (labels.includes("INBOX")) {
            broken.push({ id, problem: "inbox_present" });
            continue;
          }
          const original = originals.get(id) ?? [];
          if (original.includes("UNREAD") && !labels.includes("UNREAD")) {
            broken.push({ id, problem: "unread_lost" });
            continue;
          }
          verified.push(id);
        }
        return { broken, verified };
      });

    // The write phase: ONE batchModify, verification BEFORE any log row,
    // then the run summary. Verification failures exit 1; so does the
    // once-per-outage escalation.
    const archivePhase = (
      classifyOutput: ClassifyOutput,
      entries: readonly GmailMessage[],
      plan: Plan,
      runDir: string,
      scored: number,
      skipCounts: Record<string, number>,
      escalate: boolean,
      state: RunState
    ): Effect.Effect<number, TriageError> =>
      Effect.gen(function* archive() {
        // refuse any plan whose write form is not exactly INBOX removal
        if (
          plan.write.removeLabelIds.length !== 1 ||
          plan.write.removeLabelIds[0] !== "INBOX"
        ) {
          return yield* pipelineFailure(
            `plan write form unexpected (${jsonText(plan.write)}); refusing to execute`
          );
        }
        const rows = dedupeById(plan.qualifying);
        let archived: readonly string[] = [];
        let broken: readonly VerificationFailure[] = [];
        if (rows.length > 0) {
          const archiveIds = rows.map((row) => row.id);
          yield* gmailStep("batchModify", transport.batchModify(archiveIds));
          const originals = new Map(
            entries.map((entry) => [entry.id, entry.labelIds] as const)
          );
          const verdict = yield* verifyArchives(archiveIds, originals);
          ({ broken, verified: archived } = verdict);

          const confidenceById = new Map<string, number | null>();
          for (const row of classifyOutput.predictions) {
            if (isPredictionRow(row) && row.id !== undefined) {
              confidenceById.set(row.id, row.confidence ?? null);
            }
          }
          const rowById = new Map(rows.map((row) => [row.id, row] as const));
          const verifiedRows: VerifiedRow[] = [];
          for (const id of archived) {
            const row = rowById.get(id);
            if (row === undefined) {
              continue;
            }
            verifiedRows.push({
              ...row,
              confidence: confidenceById.get(id) ?? null,
              verified: true,
            });
          }
          yield* writeArtifact(`${runDir}/verified.json`, verifiedRows);
          if (verifiedRows.length > 0) {
            const logRows: readonly LogRow[] = yield* autoArchiveLogRows(
              verifiedRows,
              yield* nowIso
            ).pipe(
              Effect.mapError((refusal) => pipelineFailure(refusal.message))
            );
            yield* sink.append(logRows);
          }
        }

        const summary: RunSummary = {
          archived: archived.length,
          gate: plan.gate,
          listed: entries.length,
          model_version: plan.model_version,
          query: options.query,
          run_dir: runDir,
          scored,
          skipped: skipCounts,
          ts: yield* nowIso,
          verification_failures: broken,
        };
        yield* writeArtifact(`${runDir}/summary.json`, summary);
        yield* Console.log(
          `TRIAGE ok: listed=${entries.length} scored=${scored} ` +
            `archived=${archived.length} gate=${plan.gate} skips=${jsonText(skipCounts)}`
        );
        if (broken.length > 0) {
          const counts: Partial<
            Record<VerificationFailure["problem"], number>
          > = {};
          for (const { problem } of broken) {
            counts[problem] = (counts[problem] ?? 0) + 1;
          }
          yield* Console.error(
            `TRIAGE VERIFICATION FAILURES: count=${broken.length} classes=${jsonText(counts)}`
          );
          return 1;
        }
        if (escalate) {
          yield* Console.log(
            `TRIAGE ESCALATION: classifier gate=${plan.gate} for ${state.degraded_streak} consecutive runs - needs attention`
          );
          return 1;
        }
        return 0;
      });

    const orchestrate = Effect.gen(function* orchestrate() {
      const startedAt = yield* Clock.currentTimeMillis;
      const runDir = `${options.runsDir}/triage-${runStamp(startedAt)}`;

      const ids = yield* gmailStep(
        "gmail list",
        transport.listIds(options.query, options.maxPerRun)
      );
      const entries: GmailMessage[] = [];
      for (let index = 0; index < ids.length; index += options.metaBatch) {
        const chunk = ids.slice(index, index + options.metaBatch);
        const batch = yield* gmailStep(
          `gmail meta batch ${Math.floor(index / options.metaBatch) + 1}`,
          transport.metadata(chunk)
        );
        entries.push(...batch);
        if (index + options.metaBatch < ids.length) {
          yield* Effect.sleep(Duration.millis(options.metaPauseSeconds * 1000));
        }
      }

      if (options.privateArtifacts) {
        yield* fs
          .makeDirectory(runDir, { recursive: true })
          .pipe(
            Effect.mapError((error) =>
              pipelineFailure(`cannot create run dir ${runDir}: ${error._tag}`)
            )
          );
        yield* writeArtifact(`${runDir}/batch.json`, entries);
      }

      if (entries.length === 0) {
        yield* Console.log("TRIAGE ok: listed=0");
        return 0;
      }

      const classifyOutput: ClassifyOutput =
        yield* classifier.classify(entries);
      yield* writeArtifact(`${runDir}/classify-output.json`, classifyOutput);

      // graceful degradation: no writes, streak escalates once per outage
      if (classifyOutput.ok !== true || classifyOutput.degraded === true) {
        return yield* degradedPhase();
      }

      const plan: Plan = guardPlan(classifyOutput, options.cap);
      yield* writeArtifact(`${runDir}/plan.json`, plan);
      const { escalate, state } = yield* applyGateState(plan.gate);

      const scored = classifyOutput.predictions.filter(
        (row) => isPredictionRow(row) && row.failed !== true
      ).length;
      const skipCounts = skipCountsOf(plan.skipped);

      if (options.dryRun) {
        return yield* dryRunPhase(entries.length, plan, scored, skipCounts);
      }
      return yield* archivePhase(
        classifyOutput,
        entries,
        plan,
        runDir,
        scored,
        skipCounts,
        escalate,
        state
      );
    });

    return yield* orchestrate.pipe(Effect.ensuring(releaseLock));
  });
