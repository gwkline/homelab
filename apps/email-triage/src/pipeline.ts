import { Clock, Console, Effect, Exit, Schema } from "effect";

import { Classifier } from "./classifier.ts";
import { PredictionRow, pipelineFailure, TriageError } from "./domain.ts";
import type { ClassifyOutput, GmailMessage } from "./domain.ts";
import { GmailTransport } from "./gmail/transport.ts";
import type { GmailTransportService, MessagePage } from "./gmail/transport.ts";
import { DEFAULT_CAP, NEURAL_PREFIX, plan } from "./guard.ts";
import { logSummaryCoverage } from "./log.ts";
import { acquireLease, releaseLease, workerStore } from "./state.ts";
import type { Health, WorkerState } from "./state.ts";

export type TriageMode = Parameters<GmailTransportService["verify"]>[0];

export interface TriageOptions {
  readonly cap: number;
  readonly healthDir?: string;
  readonly maxPerRun: number;
  readonly mode: TriageMode;
  readonly stateDir: string;
}

const isoNow = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString())
);
const auth = (error: unknown) =>
  error instanceof TriageError && error.auth === true;
const scope = (error: unknown) =>
  error instanceof TriageError && error.scope === true;
const failureOutcome = (error: unknown): Health["outcome"] => {
  if (auth(error)) {
    return "auth";
  }
  return scope(error) ? "scope" : "error";
};
const badRequest = (error: unknown) =>
  error instanceof TriageError && error.status === 400;

const read = <A>(attempt: Effect.Effect<A, TriageError>) => {
  const bounded = attempt.pipe(
    Effect.timeout("90 seconds"),
    Effect.mapError((error) =>
      error instanceof TriageError ? error : pipelineFailure("provider timeout")
    )
  );
  return bounded.pipe(
    Effect.catchTag("TriageError", (error) =>
      Effect.gen(function* retryRead() {
        if (auth(error) || scope(error) || badRequest(error)) {
          return yield* Effect.fail(error);
        }
        yield* Effect.sleep("500 millis");
        return yield* bounded;
      })
    )
  );
};

const decodePrediction = Schema.decodeUnknownOption(PredictionRow);
const probability = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1;
const validPrediction = (row: PredictionRow) =>
  row.failed === false &&
  row.degraded !== true &&
  (row.predicted === "archive" ||
    row.predicted === "respond" ||
    row.predicted === "mark-read") &&
  row.model_version?.startsWith(NEURAL_PREFIX) === true &&
  probability(row.probabilities?.archive) &&
  probability(row.probabilities?.respond) &&
  Object.values(row.probabilities ?? {}).every(probability);

const fullBatch = (
  messages: readonly GmailMessage[],
  scores: ClassifyOutput
) => {
  if (
    !scores.ok ||
    scores.degraded === true ||
    !scores.model_version?.startsWith(NEURAL_PREFIX) ||
    scores.count !== messages.length ||
    scores.predictions.length !== messages.length
  ) {
    return null;
  }
  const byId = new Map(messages.map((message) => [message.id, message]));
  const rows: PredictionRow[] = [];
  for (const untrusted of scores.predictions) {
    const parsed = decodePrediction(untrusted);
    if (parsed._tag !== "Some") {
      return null;
    }
    const row = parsed.value;
    const message = byId.get(row.id ?? "");
    if (!message || !validPrediction(row)) {
      return null;
    }
    byId.delete(message.id);
    rows.push({ ...row, ...message });
  }
  return rows;
};

const cursorKey = (mode: TriageMode) => {
  if (mode === "evaluation") {
    return "evaluationCursor";
  }
  return mode === "write" ? "writeCursor" : "dryCursor";
};

const reconcile = (
  state: WorkerState,
  transport: GmailTransportService,
  store: ReturnType<typeof workerStore>
) =>
  Effect.gen(function* reconcileWrite() {
    const labels = yield* read(
      transport.labelsFor(state.pending.map(({ id }) => id))
    );
    const byId = new Map(labels.map((row) => [row.id, row]));
    if (
      labels.length !== state.pending.length ||
      byId.size !== labels.length ||
      state.pending.some(({ id }) => byId.get(id)?.labels === undefined)
    ) {
      return yield* pipelineFailure("readback incomplete");
    }
    const at = yield* isoNow;
    const audit = state.pending.map(({ id, unread }) => {
      const current = byId.get(id)?.labels;
      if (current === null) {
        return { at, id, status: "absent" as const };
      }
      return {
        at,
        id,
        status:
          current &&
          !current.includes("INBOX") &&
          current.includes("UNREAD") === unread
            ? ("verified" as const)
            : ("uncertain" as const),
      };
    });
    yield* store.save({
      ...state,
      audit: [...state.audit, ...audit],
      pending: [],
    });
    return audit.every(({ status }) => status !== "uncertain")
      ? ("ok" as const)
      : ("error" as const);
  });

const clamp = (value: number, fallback: number) =>
  Number.isFinite(value)
    ? Math.max(0, Math.min(DEFAULT_CAP, Math.trunc(value)))
    : fallback;

const selection = (state: WorkerState, mode: TriageMode, page: MessagePage) => {
  if (mode === "write") {
    const attempted = new Set(state.audit.map(({ id }) => id));
    return {
      ids: page.ids.filter((id) => !attempted.has(id)),
      remember: (next: WorkerState) => next,
    };
  }
  if (!page.dedupe) {
    return { ids: page.ids, remember: (next: WorkerState) => next };
  }
  const key = mode === "evaluation" ? "evaluationScored" : "dryScored";
  const seen = new Set(state[key]);
  const ids = page.ids.filter((id) => !seen.has(id));
  return {
    ids,
    remember: (next: WorkerState) => ({ ...next, [key]: [...seen, ...ids] }),
  };
};

const saveDegraded = (
  page: MessagePage,
  store: ReturnType<typeof workerStore>,
  next: WorkerState
) =>
  (page.dedupe ? Effect.void : store.save(next)).pipe(
    Effect.as("degraded" as const)
  );

const workPage = (
  options: TriageOptions,
  limit: number,
  store: ReturnType<typeof workerStore>,
  transport: GmailTransportService,
  state: WorkerState,
  binding: string
) =>
  Effect.gen(function* processPage() {
    const classifier = yield* Classifier;
    const { mode } = options;
    const key = cursorKey(mode);
    const cursor = state[key];
    const page = yield* read(transport.listPage(cursor, limit)).pipe(
      Effect.catch((error) =>
        cursor !== null && badRequest(error)
          ? Effect.succeed(null)
          : Effect.fail(error)
      )
    );
    if (page === null) {
      yield* store.save({ ...state, [key]: null });
      return "error" as const;
    }
    if (
      page.ids.length > limit ||
      new Set(page.ids).size !== page.ids.length ||
      page.ids.includes("") ||
      (page.next !== null && (page.next === "" || page.next === cursor))
    ) {
      yield* logSummaryCoverage(page, 0, 0);
      return "degraded" as const;
    }
    const next = { ...state, binding, [key]: page.next };
    const { ids, remember } = selection(state, mode, page);
    const previouslyScored = page.ids.length - ids.length;
    const coverage = page.incomplete ? ("degraded" as const) : ("ok" as const);
    if (ids.length === 0) {
      yield* logSummaryCoverage(page, previouslyScored, 0);
      yield* store.save(next);
      return coverage;
    }
    const messages = yield* read(transport.metadata(ids)).pipe(
      Effect.tapError(() => logSummaryCoverage(page, previouslyScored, 0))
    );
    const messageById = new Map(
      messages.map((message) => [message.id, message])
    );
    if (
      messages.length !== ids.length ||
      messageById.size !== ids.length ||
      !ids.every((id) => messageById.has(id))
    ) {
      yield* logSummaryCoverage(page, previouslyScored, 0);
      return yield* saveDegraded(page, store, next);
    }
    const scores = yield* classifier.classify(messages).pipe(
      Effect.timeout("120 seconds"),
      Effect.orElseSucceed(() => null)
    );
    const predictions = scores === null ? null : fullBatch(messages, scores);
    if (!predictions || scores === null) {
      yield* logSummaryCoverage(page, previouslyScored, 0);
      return yield* saveDegraded(page, store, next);
    }
    yield* logSummaryCoverage(page, previouslyScored, predictions.length);
    const guarded = plan(
      { ...scores, predictions },
      clamp(options.cap, DEFAULT_CAP)
    );
    const pending = guarded.qualifying.flatMap(({ id }) => {
      const labels = messageById.get(id)?.labelIds ?? [];
      return labels.includes("INBOX") && labels.includes("UNREAD")
        ? [{ id, unread: true }]
        : [];
    });
    yield* Console.log(
      `TRIAGE mode=${mode} processed=${ids.length} eligible=${pending.length}`
    );
    if (mode !== "write" || pending.length === 0) {
      yield* store.save(remember(next));
      return coverage;
    }
    const at = yield* isoNow;
    const inFlight: WorkerState = {
      ...next,
      audit: [
        ...next.audit,
        ...pending.map(({ id }) => ({ at, id, status: "attempted" as const })),
      ],
      pending,
    };
    yield* store.save(inFlight);
    const result = yield* transport
      .batchModify(pending.map(({ id }) => id))
      .pipe(Effect.timeout("45 seconds"), Effect.result);
    if (result._tag === "Failure" && auth(result.failure)) {
      return "auth" as const;
    }
    return yield* reconcile(inFlight, transport, store);
  });

const work = (options: TriageOptions, store: ReturnType<typeof workerStore>) =>
  Effect.gen(function* verifiedWork() {
    const transport = yield* GmailTransport;
    const { mode } = options;
    const binding = yield* read(transport.verify(mode)).pipe(
      Effect.catchTag("TriageError", (error) =>
        auth(error) ? Effect.fail(error) : Effect.succeed(null)
      )
    );
    if (!binding || (mode === "write" && !transport.canWrite)) {
      return "scope" as const;
    }
    const state = yield* store.state;
    const messageState = yield* store.messages;
    if (
      (state.binding !== null && state.binding !== binding) ||
      (messageState !== null &&
        (messageState.binding !== binding || mode === "write"))
    ) {
      return "scope" as const;
    }
    const limit = clamp(options.maxPerRun, 40);
    if (limit === 0) {
      return "ok" as const;
    }
    if (mode === "write" && state.pending.length > 0) {
      return yield* reconcile(state, transport, store);
    }
    return yield* workPage(options, limit, store, transport, state, binding);
  });

export const runWorker = <E, R>(
  options: TriageOptions,
  execute: (
    store: ReturnType<typeof workerStore>
  ) => Effect.Effect<Health["outcome"], E, R>
) =>
  Effect.acquireUseRelease(
    acquireLease(options.stateDir),
    (fd) =>
      Effect.gen(function* runWithLease() {
        if (fd === null) {
          return 0;
        }
        const store = workerStore(options.stateDir, options.healthDir);
        const lastSuccessAt = (yield* store.health)?.lastSuccessAt ?? null;
        const lastAttemptAt = yield* isoNow;
        yield* store.saveHealth({
          lastAttemptAt,
          lastSuccessAt,
          outcome: "error",
          version: 1,
        });
        const result = yield* execute(store).pipe(
          Effect.timeout("10 minutes"),
          Effect.catch((error) => Effect.succeed(failureOutcome(error))),
          Effect.exit
        );
        const outcome: Health["outcome"] = Exit.isSuccess(result)
          ? result.value
          : "error";
        yield* store.saveHealth({
          lastAttemptAt,
          lastSuccessAt:
            outcome === "ok" && options.mode !== "evaluation"
              ? yield* isoNow
              : lastSuccessAt,
          outcome,
          version: 1,
        });
        yield* Console.log(`TRIAGE outcome=${outcome}`);
        return outcome === "ok" ? 0 : 1;
      }),
    releaseLease
  );

export const runTriage = (options: TriageOptions) =>
  runWorker(options, (store) => work(options, store));
