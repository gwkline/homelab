import { createHash } from "node:crypto";

import { Clock, Console, Effect, Result, Schema } from "effect";

import { Classifier } from "./classifier.ts";
import { pipelineFailure, PredictionRow } from "./domain.ts";
import type { ClassifyOutput } from "./domain.ts";
import { ExecutorMessages } from "./gmail/executor-messages.ts";
import type {
  MessageLabels,
  MessageMailbox,
  MessageMetadata,
} from "./gmail/executor-messages.ts";
import { DEFAULT_CAP, NEURAL_PREFIX, plan } from "./guard.ts";
import { runWorker } from "./pipeline.ts";
import type { TriageOptions } from "./pipeline.ts";
import { emptySweep } from "./state.ts";
import type {
  MessageIntent,
  MessageState,
  WorkerState,
  workerStore,
} from "./state.ts";

type Store = ReturnType<typeof workerStore>;

const classes = ["archive", "respond", "mark-read"] as const;
type Label = (typeof classes)[number];
const decodeRow = Schema.decodeUnknownOption(PredictionRow);
const probability = (n: number | undefined): n is number =>
  n !== undefined && Number.isFinite(n) && n >= 0 && n <= 1;

const calibrated = (
  label: unknown,
  values: PredictionRow["probabilities"]
): label is Label => {
  const archive = values?.archive;
  const respond = values?.respond;
  const markRead = values?.["mark-read"];
  if (
    !probability(archive) ||
    !probability(respond) ||
    !probability(markRead) ||
    Object.keys(values ?? {}).length !== classes.length ||
    Math.abs(archive + respond + markRead - 1) > 0.000150000001
  ) {
    return false;
  }
  if (label === "archive") {
    return archive >= markRead;
  }
  if (label === "mark-read") {
    return markRead >= archive;
  }
  return label === "respond";
};

const completeBatch = (
  messages: readonly MessageMetadata[],
  batch: ClassifyOutput | null
) => {
  const version = batch?.model_version;
  if (
    !batch?.ok ||
    batch.degraded === true ||
    version?.startsWith(NEURAL_PREFIX) !== true ||
    batch.count !== messages.length ||
    batch.predictions.length !== messages.length
  ) {
    return null;
  }
  const byId = new Map(messages.map((message) => [message.id, message]));
  const rows = [];
  for (const value of batch.predictions) {
    const parsed = decodeRow(value);
    if (parsed._tag !== "Some") {
      return null;
    }
    const row = parsed.value;
    const message = byId.get(row.id ?? "");
    if (
      !message ||
      row.threadId !== message.threadId ||
      row.failed !== false ||
      row.skipped === true ||
      row.degraded === true ||
      row.model_version !== version ||
      !calibrated(row.predicted, row.probabilities) ||
      !row.probabilities
    ) {
      return null;
    }
    byId.delete(message.id);
    rows.push({
      ...row,
      ...message,
      model_version: version,
      predicted: row.predicted,
      probabilities: row.probabilities,
    });
  }
  return rows;
};

const protectedLabel = new Set(["STARRED", "SENT", "DRAFT", "SPAM", "TRASH"]);
const snippetText = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;
const eligibleLabels = (row: MessageLabels) =>
  row.labelIds.includes("INBOX") && row.labelIds.includes("UNREAD");
const sameLabels = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((label) => right.includes(label));
const matches = (
  actual: MessageLabels,
  expected: MessageLabels,
  labels: readonly string[]
) =>
  actual.id === expected.id &&
  actual.threadId === expected.threadId &&
  sameLabels(actual.labelIds, labels);

const fingerprint = (row: MessageMetadata) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        row.threadId,
        row.from,
        row.subject,
        row.snippet,
        row.labelIds.toSorted(),
      ])
    )
    .digest("hex");

const report = (counts: {
  archived: number;
  backlog: boolean;
  deferred: number;
  eligible: number;
  pending: number;
  predicted: Readonly<Record<Label, number>>;
  scored: number;
  skipped: {
    absent: number;
    attempted: number;
    changed: number;
    guard: number;
    labels: number;
    missingSnippet: number;
    unchanged: number;
  };
}) =>
  Console.log(
    JSON.stringify({ event: "triage_message_completion", ...counts })
  );

const emptyCounts = () => ({
  archived: 0,
  backlog: false,
  deferred: 0,
  eligible: 0,
  pending: 0,
  predicted: { archive: 0, "mark-read": 0, respond: 0 },
  scored: 0,
  skipped: {
    absent: 0,
    attempted: 0,
    changed: 0,
    guard: 0,
    labels: 0,
    missingSnippet: 0,
    unchanged: 0,
  },
});

const reconcile = (
  mailbox: MessageMailbox,
  store: Store,
  state: MessageState
) =>
  Effect.gen(function* reconcileMessages() {
    const audit: MessageState["audit"][number][] = [];
    const pending: MessageIntent[] = [];
    for (const intent of state.pending) {
      const read = yield* Effect.result(mailbox.labels(intent.id));
      if (Result.isFailure(read)) {
        if (read.failure.auth || read.failure.scope) {
          return yield* read.failure;
        }
        if (read.failure.status === 404) {
          audit.push({ ...intent, outcome: "absent" });
        } else {
          pending.push(intent);
        }
        continue;
      }
      const expected = intent.labelIds.filter((label) => label !== "INBOX");
      audit.push({
        ...intent,
        outcome: matches(read.success, intent, expected)
          ? "verified"
          : "uncertain",
      });
    }
    yield* store.saveMessages({
      ...state,
      audit: [...state.audit, ...audit],
      pending,
    });
    return {
      archived: audit.filter(({ outcome }) => outcome === "verified").length,
      pending: pending.length,
    };
  });

const selectMessages = (
  mailbox: MessageMailbox,
  entries: readonly { id: string; threadId: string }[],
  attempted: ReadonlySet<string>,
  held: Readonly<Record<string, string>>,
  writes: boolean,
  counts: ReturnType<typeof emptyCounts>
) =>
  Effect.gen(function* collectCandidates() {
    const candidates: MessageMetadata[] = [];
    for (const entry of entries) {
      if (attempted.has(entry.id)) {
        counts.skipped.attempted += 1;
        continue;
      }
      const row = yield* mailbox.get(entry.id).pipe(
        Effect.catchIf(
          (error) => !error.auth && !error.scope && error.status === 404,
          () => Effect.succeed(null)
        )
      );
      if (row === null) {
        counts.skipped.absent += 1;
        continue;
      }
      if (row.threadId !== entry.threadId) {
        return yield* pipelineFailure("Executor Gmail thread mismatch");
      }
      if (
        !eligibleLabels(row) ||
        row.labelIds.some((label) => protectedLabel.has(label))
      ) {
        counts.skipped.labels += 1;
      } else if (writes && !snippetText.test(row.snippet)) {
        counts.skipped.missingSnippet += 1;
      } else if (held[row.id] === fingerprint(row)) {
        counts.skipped.unchanged += 1;
      } else {
        candidates.push(row);
      }
    }
    return candidates;
  });

const scan = (
  mailbox: MessageMailbox,
  store: Store,
  state: MessageState,
  options: TriageOptions,
  counts: ReturnType<typeof emptyCounts>,
  legacyAudit: WorkerState["audit"]
) =>
  Effect.gen(function* scanMessages() {
    const classifier = yield* Classifier;
    const key = options.mode === "write" ? "write" : "shadow";
    const sweep = state[key];
    const limit = Math.min(
      DEFAULT_CAP,
      Math.max(0, Math.trunc(options.maxPerRun))
    );
    if (!Number.isFinite(limit) || limit === 0) {
      counts.backlog = sweep.tokens.length > 0;
      return "ok" as const;
    }
    const tokens = limit === sweep.limit ? sweep.tokens : [];
    const cursor = tokens.at(-1) ?? null;
    counts.backlog = true;
    const page = yield* mailbox
      .list(cursor, limit)
      .pipe(
        Effect.catch((error) =>
          cursor !== null &&
          !error.auth &&
          (error.status === 400 || error.status === 410)
            ? Effect.succeed(null)
            : Effect.fail(error)
        )
      );
    if (page === null || (page.next !== null && tokens.includes(page.next))) {
      yield* store.saveMessages({
        ...state,
        [key]: { ...sweep, limit, tokens: [] },
      });
      return "degraded" as const;
    }
    const next = {
      ...sweep,
      limit,
      tokens: page.next === null ? [] : [...tokens, page.next],
    };
    const candidates = yield* selectMessages(
      mailbox,
      page.entries,
      new Set(
        [...state.audit, ...state.pending, ...legacyAudit].map(({ id }) => id)
      ),
      sweep.held,
      key === "write",
      counts
    );
    if (candidates.length === 0) {
      yield* store.saveMessages({ ...state, [key]: next });
      counts.backlog = page.next !== null;
      return "ok" as const;
    }

    const batch = yield* classifier.classify(candidates).pipe(
      Effect.timeout("90 seconds"),
      Effect.orElseSucceed(() => null)
    );
    const rows = completeBatch(candidates, batch);
    if (!rows) {
      return "degraded" as const;
    }
    counts.scored = rows.length;
    for (const row of rows) {
      counts.predicted[row.predicted] += 1;
    }
    const cap = Math.min(DEFAULT_CAP, Math.max(0, Math.trunc(options.cap)));
    if (!Number.isFinite(cap)) {
      return "error" as const;
    }
    const guarded = plan({ ok: true, predictions: rows }, cap);
    counts.skipped.guard = guarded.skipped.length;
    counts.deferred = guarded.deferred_over_cap?.length ?? 0;
    counts.eligible = guarded.qualifying.length + counts.deferred;
    const hold = new Set(guarded.skipped.map(({ id }) => id));
    const held = {
      ...sweep.held,
      ...Object.fromEntries(
        rows
          .filter((row) => key === "shadow" || hold.has(row.id))
          .map((row) => [row.id, fingerprint(row)])
      ),
    };
    const updated = { ...state, [key]: { ...next, held } };
    if (key === "shadow" || guarded.qualifying.length === 0) {
      yield* store.saveMessages(updated);
      counts.backlog = page.next !== null;
      return "ok" as const;
    }
    const outcome = yield* archive(
      mailbox,
      store,
      updated,
      rows.filter((row) => guarded.qualifying.some(({ id }) => id === row.id)),
      counts
    );
    if (outcome === "ok") {
      counts.backlog = page.next !== null;
    }
    return outcome;
  });

const archive = (
  mailbox: MessageMailbox,
  store: Store,
  state: MessageState,
  rows: NonNullable<ReturnType<typeof completeBatch>>,
  counts: ReturnType<typeof emptyCounts>
) =>
  Effect.gen(function* archiveMessages() {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    const pending: MessageIntent[] = [];
    for (const row of rows) {
      const current = yield* mailbox.labels(row.id);
      if (!matches(current, row, row.labelIds)) {
        counts.skipped.changed = 1;
        counts.eligible -= 1;
        return "degraded" as const;
      }
      pending.push({
        at,
        id: row.id,
        labelIds: row.labelIds,
        model: row.model_version,
        probabilities: row.probabilities,
        reason: "remove_INBOX_keep_UNREAD",
        threadId: row.threadId,
      });
    }
    yield* mailbox.reverify;
    const checked = yield* mailbox.checkLabels(pending);
    const fresh = pending.filter((_, index) => checked[index] === true);
    counts.skipped.changed += pending.length - fresh.length;
    counts.eligible -= pending.length - fresh.length;
    if (fresh.length === 0) {
      return "degraded" as const;
    }
    const inFlight = { ...state, pending: fresh };
    yield* store.saveMessages(inFlight);
    counts.pending = fresh.length;
    yield* mailbox
      .mutate(fresh.map(({ id }) => id))
      .pipe(Effect.timeout("45 seconds"));
    Object.assign(counts, yield* reconcile(mailbox, store, inFlight));
    return counts.archived === fresh.length
      ? ("ok" as const)
      : ("error" as const);
  });

const process = (
  options: TriageOptions,
  store: Store,
  counts: ReturnType<typeof emptyCounts>
) =>
  Effect.gen(function* processMessages() {
    const transport = yield* ExecutorMessages;
    if (options.mode === "evaluation") {
      return "scope" as const;
    }
    const mailbox = yield* transport.open(options.mode);
    const legacy = yield* store.state;
    const stored = yield* store.messages;
    if (
      (legacy.binding !== null && legacy.binding !== mailbox.binding) ||
      (stored !== null && stored.binding !== mailbox.binding) ||
      legacy.pending.length > 0
    ) {
      return "scope" as const;
    }
    const state = stored ?? {
      audit: [],
      binding: mailbox.binding,
      pending: [],
      shadow: emptySweep,
      write: emptySweep,
    };
    counts.pending = state.pending.length;
    if (state.pending.length > 0 && options.mode === "write") {
      counts.backlog = state.write.tokens.length > 0;
      Object.assign(counts, yield* reconcile(mailbox, store, state));
      return counts.archived === state.pending.length
        ? ("ok" as const)
        : ("error" as const);
    }
    return yield* scan(mailbox, store, state, options, counts, legacy.audit);
  });

export const runMessageWorker = (options: TriageOptions) =>
  runWorker(options, (store) =>
    Effect.suspend(() => {
      const counts = emptyCounts();
      return process(options, store, counts).pipe(
        Effect.ensuring(Effect.suspend(() => report(counts)))
      );
    })
  );
