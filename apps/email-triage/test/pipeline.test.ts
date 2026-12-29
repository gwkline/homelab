// Pipeline tests: the full triage run against faked Gmail transports,
// faked classifier answers and a captured log sink — NO network, no
// real Gmail. The executor transport's elicitation-pause protocol (the
// security-critical write path) is exercised against a scripted fake
// HttpClient.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Cause, ConfigProvider, Console, Effect, Exit, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { expect } from "vitest";
import { parse } from "yaml";

import { manifests } from "../../../deploy/email-triage/manifests.ts";
import { renderBase } from "../../../scripts/ci/render-manifests.ts";
import { Classifier } from "../src/classifier.ts";
import type { ClassifyOutput, GmailMessage, LogRow } from "../src/domain.ts";
import { gmailFailure, TriageError } from "../src/domain.ts";
import { ExecutorGmail, expectedBatchModify } from "../src/gmail/executor.ts";
import { GmailTransport } from "../src/gmail/transport.ts";
import type {
  GmailTransportService,
  LabelsReadback,
} from "../src/gmail/transport.ts";
import { plan as guardPlan } from "../src/guard.ts";
import { LogSink, StdoutSinkLive } from "../src/log.ts";
import { runTriageEntry } from "../src/main.ts";
import type { TriageOptions } from "../src/pipeline.ts";
import { runTriage } from "../src/pipeline.ts";

// ------------------------------------------------------------- fixtures

const INBOX: readonly GmailMessage[] = [
  {
    from: "digest@weekly-roundup.test",
    id: "msg-a",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "Ten links we loved this week.",
    subject: "Your weekly roundup",
  },
  {
    from: "b@newsletters.test",
    id: "msg-b",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "More stories for you.",
    subject: "Daily digest B",
  },
  {
    from: "boss@widgets-inc.test",
    id: "msg-c",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "Can you take a first pass at the deck?",
    subject: "Re: quarterly plan",
  },
];

const healthyOutput = (): ClassifyOutput => ({
  count: 3,
  degraded: false,
  model_version: "neural-v4",
  ok: true,
  predictions: [
    {
      confidence: 0.99,
      failed: false,
      from: "digest@weekly-roundup.test",
      id: "msg-a",
      labelIds: ["INBOX", "UNREAD"],
      model_version: "neural-v4",
      predicted: "archive",
      probabilities: { archive: 0.99, "mark-read": 0.006, respond: 0.004 },
      snippet: "Ten links we loved this week.",
      subject: "Your weekly roundup",
    },
    {
      confidence: 0.97,
      failed: false,
      from: "b@newsletters.test",
      id: "msg-b",
      labelIds: ["INBOX", "UNREAD"],
      model_version: "neural-v4",
      predicted: "archive",
      probabilities: { archive: 0.97, "mark-read": 0.027, respond: 0.003 },
      snippet: "More stories for you.",
      subject: "Daily digest B",
    },
    {
      confidence: 0.72,
      failed: false,
      from: "boss@widgets-inc.test",
      id: "msg-c",
      labelIds: ["INBOX", "UNREAD"],
      model_version: "neural-v4",
      predicted: "respond",
      probabilities: { archive: 0.11, "mark-read": 0.17, respond: 0.72 },
      snippet: "Can you take a first pass at the deck?",
      subject: "Re: quarterly plan",
    },
  ],
});

const degradedOutput = (): ClassifyOutput => ({
  degraded: true,
  ok: false,
  predictions: [],
  reason: "classifier unreachable",
});

const baseOptions = (runsDir: string): TriageOptions => ({
  cap: 50,
  degradedStreakEscalate: 12,
  dryRun: false,
  gmailBackoffSeconds: 0.01,
  gmailRetries: 3,
  lockStaleSeconds: 900,
  maxPerRun: 40,
  metaBatch: 40,
  metaPauseSeconds: 0.001,
  privateArtifacts: true,
  query: "is:unread in:inbox",
  runsDir,
});

// ------------------------------------------------------------- the fakes

interface GmailSpec {
  readonly entries?: readonly GmailMessage[];
  readonly labelsAfter?: (id: string) => readonly string[];
  readonly listFailures?: readonly TriageError[];
  readonly modifyFailures?: readonly TriageError[];
  readonly readback?: (ids: readonly string[]) => readonly LabelsReadback[];
}

const makeGmail = (spec: GmailSpec) => {
  const entries = spec.entries ?? INBOX;
  const labelsAfter = spec.labelsAfter ?? (() => ["UNREAD"]);
  const listFailures = [...(spec.listFailures ?? [])];
  const modifyFailures = [...(spec.modifyFailures ?? [])];
  const calls = {
    batchModify: [] as (readonly string[])[],
    labels: [] as (readonly string[])[],
    list: 0,
  };
  const service: GmailTransportService = {
    batchModify: (ids) =>
      Effect.gen(function* modify() {
        calls.batchModify.push(ids);
        const failed = modifyFailures.shift();
        if (failed !== undefined) {
          return yield* failed;
        }
      }),
    labelsFor: (ids) =>
      Effect.sync(() => {
        calls.labels.push(ids);
        return (
          spec.readback?.(ids) ??
          ids.map((id) => ({ id, labels: labelsAfter(id) }))
        );
      }),
    listIds: (_query, cap) =>
      Effect.gen(function* list() {
        calls.list += 1;
        const failed = listFailures.shift();
        if (failed !== undefined) {
          return yield* failed;
        }
        return entries.map((entry) => entry.id).slice(0, cap);
      }),
    metadata: (ids) =>
      Effect.succeed(
        ids.flatMap((id) => {
          const found = entries.find((entry) => entry.id === id);
          return found === undefined ? [] : [found];
        })
      ),
  };
  return { calls, layer: Layer.succeed(GmailTransport, service) };
};

const makeHarness = (
  spec: GmailSpec,
  output: () => ClassifyOutput,
  sharedRows?: readonly LogRow[]
) => {
  const runsDir = mkdtempSync(path.join(tmpdir(), "email-triage-test-"));
  const gmail = makeGmail(spec);
  const logRows: LogRow[] = [];
  const messages: string[] = [];
  const stderr: string[] = [];
  const stdout: string[] = [];
  const capture: Console.Console = {
    ...console,
    error: (...args: readonly unknown[]) => {
      const line = args.join(" ");
      messages.push(line);
      stderr.push(line);
    },
    log: (...args: readonly unknown[]) => {
      const line = args.join(" ");
      messages.push(line);
      stdout.push(line);
    },
  };
  const sink =
    sharedRows === undefined
      ? Layer.succeed(LogSink, {
          append: (rows) =>
            Effect.sync(() => {
              logRows.push(...rows);
            }),
        })
      : StdoutSinkLive;
  const classifier = Layer.effect(
    Classifier,
    Effect.gen(function* buildClassifier() {
      const log = yield* LogSink;
      return {
        classify: () =>
          Effect.sync(output).pipe(
            Effect.tap(() =>
              sharedRows === undefined ? Effect.void : log.append(sharedRows)
            )
          ),
      };
    })
  ).pipe(Layer.provideMerge(sink));
  const layers = Layer.mergeAll(gmail.layer, classifier, NodeServices.layer);
  const call = (options?: Partial<TriageOptions>) =>
    runTriage({
      ...baseOptions(runsDir),
      privateArtifacts: sharedRows === undefined,
      ...options,
    }).pipe(
      Effect.provide(layers),
      Effect.provideService(Console.Console, capture)
    );
  return {
    call,
    calls: gmail.calls,
    cleanup: () => rmSync(runsDir, { force: true, recursive: true }),
    entry: (
      env: Record<string, string>,
      argv: readonly string[],
      options?: Partial<TriageOptions>
    ) =>
      runTriageEntry(argv, (mode) =>
        call({ ...options, dryRun: mode === "dry-run" })
      ).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env })
        ),
        Effect.provideService(Console.Console, capture)
      ),
    logRows,
    messages,
    runsDir,
    stderr,
    stdout,
  };
};

// Pure helpers: JSON reads live outside Effect code.
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const jsonText = (value: unknown): string => JSON.stringify(value);

const stateOf = (runsDir: string): Record<string, unknown> =>
  parseJson(
    readFileSync(path.join(runsDir, "triage-state.json"), "utf-8")
  ) as Record<string, unknown>;

// --------------------------------------------------------------- the run

it.live("a healthy run archives the guard's rows, verifies, then logs", () =>
  Effect.gen(function* happyPath() {
    const harness = makeHarness({}, healthyOutput);
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const code = yield* harness.call();
    expect(code).toBe(0);
    // ONE batchModify, ids ordered by p_archive descending
    expect(harness.calls.batchModify).toEqual([["msg-a", "msg-b"]]);
    // the respond row is protected: it was never written, never logged
    expect(harness.logRows).toHaveLength(2);
    expect(
      harness.logRows.every(
        (row) => "write" in row && row.write === "remove_INBOX_keep_UNREAD"
      )
    ).toBe(true);
    for (const id of ["msg-a", "msg-b"]) {
      const row = harness.logRows.find(
        (candidate) => "message_id" in candidate && candidate.message_id === id
      );
      expect(row).toMatchObject({
        auto_archive: true,
        message_id: id,
        predicted: "archive",
        verified: true,
        write: "remove_INBOX_keep_UNREAD",
      });
    }
    const summary = harness.messages
      .map((line) => line.startsWith("TRIAGE ok:"))
      .filter(Boolean).length;
    expect(summary).toBe(1);
    expect(
      harness.messages.some((line) => line.includes("archived=2 gate=neural"))
    ).toBe(true);
    expect(
      harness.messages.some((line) => line.includes("flagged:respond"))
    ).toBe(true);
    // state reset by the healthy gate
    expect(stateOf(harness.runsDir)).toMatchObject({
      degraded_streak: 0,
      escalated: false,
      last_gate: "neural",
    });
    // run artifacts landed under the timestamped run dir
    const runDirs = readdirSync(harness.runsDir).filter((name) =>
      /^triage-\d{8}-\d{6}$/u.test(name)
    );
    expect(runDirs).toHaveLength(1);
    const runDirPath = path.join(harness.runsDir, runDirs[0] ?? "");
    for (const artifact of [
      "batch.json",
      "classify-output.json",
      "plan.json",
      "verified.json",
      "summary.json",
    ]) {
      expect(existsSync(path.join(runDirPath, artifact))).toBe(true);
    }
    const planArtifact = parseJson(
      readFileSync(path.join(runDirPath, "plan.json"), "utf-8")
    ) as Record<string, unknown>;
    expect(planArtifact.gate).toBe("neural");
    expect(
      (planArtifact.qualifying as readonly { id: string }[]).map(
        (row) => row.id
      )
    ).toEqual(["msg-a", "msg-b"]);
    const verifiedArtifact = parseJson(
      readFileSync(path.join(runDirPath, "verified.json"), "utf-8")
    ) as readonly { id: string; verified: boolean }[];
    expect(verifiedArtifact.map((row) => row.id)).toEqual(["msg-a", "msg-b"]);
    expect(verifiedArtifact.every((row) => row.verified)).toBe(true);
  })
);

it.live(
  "a dry-run stops after the plan: no writes, no logs, no state save",
  () =>
    Effect.gen(function* dryRun() {
      const harness = makeHarness({}, healthyOutput);
      yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
      const code = yield* harness.call({ dryRun: true });
      expect(code).toBe(0);
      expect(harness.calls.batchModify).toEqual([]);
      expect(harness.logRows).toEqual([]);
      expect(
        harness.messages.some((line) =>
          line.includes("TRIAGE dry-run: listed=3 scored=3")
        )
      ).toBe(true);
      expect(
        harness.messages.some((line) =>
          line.includes("qualifying=2 has_note=false")
        )
      ).toBe(true);
      // the plan branch never saves state on a dry run
      expect(() => stateOf(harness.runsDir)).toThrow();
    })
);

it.live("a degraded classifier writes nothing and counts the streak", () =>
  Effect.gen(function* degradedStreak() {
    const harness = makeHarness({}, degradedOutput);
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    for (let run = 1; run <= 11; run += 1) {
      const code = yield* harness.call();
      expect(code).toBe(0);
    }
    expect(harness.calls.batchModify).toEqual([]);
    expect(stateOf(harness.runsDir)).toMatchObject({ degraded_streak: 11 });
    // run 12 escalates once, with exit 1
    const escalation = yield* harness.call();
    expect(escalation).toBe(1);
    expect(
      harness.messages.some((line) =>
        line.includes(
          "TRIAGE ESCALATION: classifier degraded for 12 consecutive runs"
        )
      )
    ).toBe(true);
    expect(stateOf(harness.runsDir)).toMatchObject({
      degraded_streak: 12,
      escalated: true,
    });
    // run 13 stays quiet: one ping per outage
    const quiet = yield* harness.call();
    expect(quiet).toBe(0);
    const escalations = harness.messages.filter((line) =>
      line.includes("TRIAGE ESCALATION")
    ).length;
    expect(escalations).toBe(1);
  })
);

it.live("recovery resets the streak and the escalation latch", () =>
  Effect.gen(function* recovery() {
    const degradedHarness = makeHarness({}, degradedOutput);
    yield* Effect.addFinalizer(() => Effect.sync(degradedHarness.cleanup));
    for (let run = 0; run < 12; run += 1) {
      yield* degradedHarness.call();
    }
    expect(stateOf(degradedHarness.runsDir)).toMatchObject({
      degraded_streak: 12,
      escalated: true,
    });
    // the same state dir, a healthy run: streak and latch reset
    const recovered = makeHarness({}, healthyOutput);
    yield* Effect.addFinalizer(() => Effect.sync(recovered.cleanup));
    // reuse the degraded run's state dir
    const code = yield* recovered.call({ runsDir: degradedHarness.runsDir });
    expect(code).toBe(0);
    expect(stateOf(degradedHarness.runsDir)).toMatchObject({
      degraded_streak: 0,
      escalated: false,
      last_gate: "neural",
    });
  })
);

it.live("an INBOX that survives the write is a verification failure", () =>
  Effect.gen(function* verificationFailure() {
    const harness = makeHarness(
      {
        labelsAfter: (id) =>
          id === "msg-b" ? ["INBOX", "UNREAD"] : ["UNREAD"],
      },
      healthyOutput
    );
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const code = yield* harness.call();
    expect(code).toBe(1);
    expect(
      harness.messages.some((line) =>
        line.includes("TRIAGE VERIFICATION FAILURES")
      )
    ).toBe(true);
    expect(
      harness.messages.some((line) => line.includes('"inbox_present":1'))
    ).toBe(true);
    // only the verified row is logged
    expect(harness.logRows).toHaveLength(1);
    expect(harness.logRows[0]).toMatchObject({ message_id: "msg-a" });
  })
);

it.live("a lost UNREAD label is a verification failure", () =>
  Effect.gen(function* unreadLost() {
    const harness = makeHarness(
      { labelsAfter: (id) => (id === "msg-b" ? [] : ["UNREAD"]) },
      healthyOutput
    );
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const code = yield* harness.call();
    expect(code).toBe(1);
    expect(
      harness.messages.some((line) => line.includes('"unread_lost":1'))
    ).toBe(true);
    expect(harness.logRows).toHaveLength(1);
  })
);

it.live("a fresh lock skips the run; a stale lock is broken", () =>
  Effect.gen(function* lock() {
    const harness = makeHarness({}, healthyOutput);
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const lockPath = path.join(harness.runsDir, ".triage.lock");
    writeFileSync(lockPath, "1 2026-12-24T08:00:00-05:00");
    const skipped = yield* harness.call();
    expect(skipped).toBe(0);
    expect(
      harness.messages.some((line) =>
        line.includes("TRIAGE skipped: previous run still active")
      )
    ).toBe(true);
    expect(harness.calls.list).toBe(0);
    // stale: mtime two hours old with a 900s staleness window
    const stale = Date.now() / 1000 - 7200;
    utimesSync(lockPath, stale, stale);
    const code = yield* harness.call();
    expect(code).toBe(0);
    expect(harness.calls.list).toBe(1);
  })
);

it.live("Gmail steps retry with backoff, then succeed", () =>
  Effect.gen(function* retries() {
    const harness = makeHarness(
      {
        listFailures: [
          gmailFailure("403 upstream rejected"),
          gmailFailure("403 upstream rejected"),
        ],
      },
      healthyOutput
    );
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const code = yield* harness.call();
    expect(code).toBe(0);
    expect(harness.calls.list).toBe(3);
    expect(
      harness.messages.some(
        (line) =>
          line.includes("gmail list attempt 1 failed") &&
          line.includes("backing off")
      )
    ).toBe(true);
  })
);

it.live("a declined write is never retried and fails the run", () =>
  Effect.gen(function* declined() {
    const harness = makeHarness(
      {
        modifyFailures: [
          gmailFailure(
            "batchModify paused with unexpected args (echo != plan; declined)",
            { declined: true }
          ),
        ],
      },
      healthyOutput
    );
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    const outcome = yield* Effect.exit(harness.call());
    let failure: unknown = null;
    if (Exit.isFailure(outcome)) {
      failure = Cause.squash(outcome.cause);
    }
    expect(Exit.isFailure(outcome)).toBe(true);
    expect(failure).toBeInstanceOf(TriageError);
    if (failure instanceof TriageError) {
      expect(failure.declined).toBe(true);
      expect(failure.message).toContain("declined");
    }
    // exactly one write attempt: no blind retry of a mismatched write
    expect(harness.calls.batchModify).toHaveLength(1);
  })
);

const CANARIES = {
  error: "canary-provider-error",
  from: "canary-sender@example.test",
  id: "canary-message-id",
  label: "canary-prediction-label",
  model: "neural-canary-model",
  query: "canary-query",
  snippet: "canary-message-snippet",
  subject: "canary-message-subject",
};
const canaryMessage: GmailMessage = {
  from: CANARIES.from,
  id: CANARIES.id,
  labelIds: ["INBOX", "UNREAD"],
  snippet: CANARIES.snippet,
  subject: CANARIES.subject,
};
const canaryPrediction: LogRow = {
  confidence: 0.99,
  from: CANARIES.from,
  message_id: CANARIES.id,
  model_version: CANARIES.model,
  predicted: "archive",
  subject: CANARIES.subject,
  ts: "2026-12-24T08:00:00-05:00",
};
const canaryOutput = (): ClassifyOutput => ({
  ...healthyOutput(),
  model_version: CANARIES.model,
  predictions: [
    {
      ...canaryMessage,
      model_version: CANARIES.model,
      predicted: "archive",
      probabilities: { archive: 0.99, respond: 0.01 },
    },
    {
      ...canaryMessage,
      id: "other-id",
      model_version: CANARIES.model,
      predicted: CANARIES.label,
      probabilities: { archive: 0.01, respond: 0.99 },
    },
    {
      ...canaryMessage,
      id: "fallback-id",
      model_version: "classical",
      predicted: "archive",
      probabilities: { archive: 0.99, respond: 0.01 },
    },
  ],
});

const expectNoCanaries = ({
  stderr,
  stdout,
}: ReturnType<typeof makeHarness>) => {
  for (const channel of [stdout, stderr]) {
    for (const canary of Object.values(CANARIES)) {
      expect(channel.join("\n")).not.toContain(canary);
    }
  }
};

const makeSharedHarness = (spec: GmailSpec = {}, output = canaryOutput) =>
  makeHarness({ entries: [canaryMessage], ...spec }, output, [
    canaryPrediction,
  ]);

it.live("a freshly rendered suspended CronJob only starts shadow jobs", () =>
  Effect.gen(function* defaults() {
    const root = mkdtempSync(path.join(tmpdir(), "email-triage-manifest-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(root, { force: true, recursive: true }))
    );
    const problems = yield* renderBase(
      root,
      "email-triage",
      manifests,
      "write"
    ).pipe(Effect.provide(NodeServices.layer));
    expect(problems).toEqual([]);
    const rendered = readFileSync(
      path.join(root, "deploy/email-triage/base/cronjob.yaml"),
      "utf-8"
    );
    expect(rendered).toBe(
      readFileSync(
        new URL(
          "../../../deploy/email-triage/base/cronjob.yaml",
          import.meta.url
        ),
        "utf-8"
      )
    );
    const cronjob = parse(
      rendered
    ) as (typeof manifests)["cronjob.yaml"][number];
    expect(cronjob.spec.suspend).toBe(true);
    const [container] = cronjob.spec.jobTemplate.spec.template.spec.containers;
    expect(container?.name).toBe("triage");
    expect(container?.args).toEqual(["--dry-run"]);
    const mode = container?.env.find(
      ({ name }) => name === "TRIAGE_MODE"
    )?.value;
    expect(mode).toBe("dry-run");

    const harness = makeSharedHarness();
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    expect(
      yield* harness.entry({ TRIAGE_MODE: mode ?? "" }, container?.args ?? [])
    ).toBe(0);
    expect(harness.calls.list).toBe(1);
    expect(harness.calls.batchModify).toEqual([]);
    expect(harness.stdout.join("\n")).toContain("qualifying=1 has_note=true");
    expect(harness.stdout.join("\n")).toContain('"flagged:other":1');
    const note = guardPlan(canaryOutput(), 50).briefing_note;
    expect(note).not.toBeNull();
    expect(harness.stdout.join("\n")).not.toContain(note ?? "");
    expect(harness.stderr).toEqual([]);
    expect(readdirSync(harness.runsDir)).toEqual([]);
    expectNoCanaries(harness);
  })
);

it.live(
  "requires a valid explicit mode and lets the flag force shadow mode",
  () =>
    Effect.gen(function* modes() {
      const harness = makeSharedHarness();
      yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
      expect(yield* harness.entry({}, [])).toBe(1);
      expect(yield* harness.entry({ TRIAGE_MODE: CANARIES.error }, [])).toBe(1);
      expect(
        yield* harness.entry({ TRIAGE_MODE: CANARIES.error }, ["--dry-run"])
      ).toBe(1);
      expect(harness.calls.list).toBe(0);
      expect(harness.stderr).toContain(
        "TRIAGE FAILED: invalid_or_missing_mode"
      );
      expect(harness.stdout).toEqual([]);
      expect(yield* harness.entry({}, ["--dry-run"])).toBe(0);
      expect(yield* harness.entry({ TRIAGE_MODE: "dry-run" }, [])).toBe(0);
      expect(
        yield* harness.entry({ TRIAGE_MODE: "write" }, ["--dry-run"])
      ).toBe(0);
      expect(harness.calls.list).toBe(3);
      expect(harness.calls.batchModify).toEqual([]);
      expectNoCanaries(harness);
    })
);

it.live(
  "explicit write mode guards, verifies, and emits only aggregate rows",
  () =>
    Effect.gen(function* write() {
      const harness = makeSharedHarness();
      yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
      expect(yield* harness.entry({ TRIAGE_MODE: "write" }, [])).toBe(0);
      expect(harness.calls.batchModify).toEqual([[CANARIES.id]]);
      expect(harness.calls.labels).toEqual([[CANARIES.id]]);
      expect(
        harness.stdout.filter((line) => line.startsWith("{")).map(parseJson)
      ).toEqual([
        { auto_archived: 0, event: "triage_log_summary", total: 1 },
        { auto_archived: 1, event: "triage_log_summary", total: 1 },
      ]);
      expect(harness.stderr).toEqual([]);
      expect(readdirSync(harness.runsDir)).toEqual(["triage-state.json"]);
      expectNoCanaries(harness);
    })
);

it.live("an empty run or append never logs the query or emits a row", () =>
  Effect.gen(function* empty() {
    const harness = makeSharedHarness({ entries: [] });
    yield* Effect.addFinalizer(() => Effect.sync(harness.cleanup));
    expect(
      yield* harness.entry({}, ["--dry-run"], { query: CANARIES.query })
    ).toBe(0);
    expect(harness.stdout).toEqual(["TRIAGE ok: listed=0"]);
    expect(harness.calls.batchModify).toEqual([]);
    expectNoCanaries(harness);

    const emptySink = makeHarness({}, canaryOutput, []);
    yield* Effect.addFinalizer(() => Effect.sync(emptySink.cleanup));
    expect(yield* emptySink.entry({}, ["--dry-run"])).toBe(0);
    expect(emptySink.stdout).toHaveLength(1);
    expect(emptySink.stdout[0]).toContain("TRIAGE dry-run:");
  })
);

it.live(
  "redacts classifier degradation, Gmail errors, verification errors, and defects",
  () =>
    Effect.gen(function* failures() {
      const error = gmailFailure(CANARIES.error);
      const cases = [
        {
          code: 0,
          expected: "classifier_degraded",
          harness: makeSharedHarness({}, () => ({
            ...degradedOutput(),
            reason: CANARIES.error,
          })),
          writes: 0,
        },
        {
          code: 1,
          expected: "retry_exhausted",
          harness: makeSharedHarness({ listFailures: [error, error, error] }),
          writes: 0,
        },
        {
          code: 1,
          expected: '"readback_error":1',
          harness: makeSharedHarness({
            readback: () => [{ err: CANARIES.error, id: CANARIES.id }],
          }),
          writes: 1,
        },
        {
          code: 1,
          expected: "write_declined",
          harness: makeSharedHarness({
            modifyFailures: [gmailFailure(CANARIES.error, { declined: true })],
          }),
          writes: 1,
        },
        {
          code: 1,
          expected: "unexpected_error",
          harness: makeSharedHarness({}, () => {
            throw new Error(CANARIES.error);
          }),
          writes: 0,
        },
      ];
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const { harness } of cases) {
            harness.cleanup();
          }
        })
      );
      for (const { code, expected, harness, writes } of cases) {
        expect(yield* harness.entry({ TRIAGE_MODE: "write" }, [])).toBe(code);
        expect(harness.messages.join("\n")).toContain(expected);
        expect(harness.calls.batchModify).toHaveLength(writes);
        expectNoCanaries(harness);
      }
      expect(cases[1]?.harness.stdout.join("\n")).toContain(
        "gmail list attempt 1 failed (gmail_error)"
      );
      expect(cases[1]?.harness.stderr).toContain("TRIAGE FAILED: gmail_error");
      expect(cases[1]?.harness.calls.list).toBe(3);
    })
);

// ------------------------------------------- executor elicitation pause

interface RecordedRequest {
  readonly bodyText: string;
  readonly method: string;
  readonly sessionId: string | null;
  readonly url: string;
}

const fakeHttpClientLayer = (
  respond: (index: number) => globalThis.Response
) => {
  const requests: RecordedRequest[] = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const bodyText =
        request.body._tag === "Uint8Array" && request.body.text !== undefined
          ? request.body.text
          : "";
      requests.push({
        bodyText,
        method: request.method,
        sessionId: request.headers["mcp-session-id"] ?? null,
        url: request.url,
      });
      return HttpClientResponse.fromWeb(request, respond(requests.length - 1));
    })
  );
  return {
    layer: Layer.succeed(HttpClient.HttpClient, client),
    requests,
  };
};

const sseBody = (result: unknown): string =>
  `data: ${JSON.stringify({ id: 1, jsonrpc: "2.0", result })}\n\n`;

const executorEnv = (home: string): ConfigProvider.ConfigProvider =>
  ConfigProvider.fromEnvRecord(
    {
      EXECUTOR_TOKEN: "tok-1",
      EXECUTOR_URL: "http://executor.test/mcp",
      HOME: home,
    },
    { preserveEmptyStrings: true }
  );

const buildExecutor = (
  respond: (index: number) => globalThis.Response,
  home: string
) =>
  Effect.gen(function* build() {
    const http = fakeHttpClientLayer(respond);
    const transport = yield* Effect.provide(
      GmailTransport,
      ExecutorGmail.pipe(
        Layer.provide(http.layer),
        Layer.provide(NodeServices.layer)
      )
    ).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, executorEnv(home))
    );
    return { requests: http.requests, transport };
  });

it.live(
  "the executor rotates on the twentieth call and clears a missing session ID",
  () =>
    Effect.gen(function* rotateSession() {
      const home = mkdtempSync(path.join(tmpdir(), "email-triage-home-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(home, { force: true, recursive: true }))
      );
      const { requests, transport } = yield* buildExecutor((index) => {
        if (index === 0) {
          return new Response(sseBody({}), {
            headers: {
              "content-type": "text/event-stream",
              "mcp-session-id": "sess-1",
            },
          });
        }
        if (index === 21) {
          return Response.json({ result: {} });
        }
        if (index === 1 || index === 22) {
          return new Response("", { status: 202 });
        }
        return Response.json({
          result: { content: [{ text: '[log] {"ids":[]}', type: "text" }] },
        });
      }, home);
      for (let call = 0; call < 20; call += 1) {
        expect(yield* transport.listIds("in:inbox", 10)).toEqual([]);
      }
      expect(
        requests.map(({ bodyText, sessionId }) => [
          (parseJson(bodyText) as { method: string }).method,
          sessionId,
        ])
      ).toEqual([
        ["initialize", null],
        ["notifications/initialized", "sess-1"],
        ...Array.from({ length: 19 }, () => ["tools/call", "sess-1"]),
        ["initialize", null],
        ["notifications/initialized", null],
        ["tools/call", null],
      ]);
    })
);

it.live("the executor batchModify resumes only an exactly echoed write", () =>
  Effect.gen(function* acceptPath() {
    const home = mkdtempSync(path.join(tmpdir(), "email-triage-home-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(home, { force: true, recursive: true }))
    );
    const ids = ["m1", "m2"];
    const expected = expectedBatchModify(["t1", "t2"]);
    let request = 0;
    const { requests, transport } = yield* buildExecutor(() => {
      const index = request;
      request += 1;
      if (index === 0) {
        return new Response(sseBody({ protocolVersion: "2025-06-18" }), {
          headers: {
            "content-type": "text/event-stream",
            "mcp-session-id": "sess-1",
          },
        });
      }
      if (index === 1) {
        return new Response("", { status: 202 });
      }
      if (index === 2) {
        // the map-threads execute: readMessage rows for each id
        const rows = [
          { id: "m1", t: "t1" },
          { id: "m2", t: "t2" },
        ];
        const logLine = `[log] ${JSON.stringify({ batch: rows })}`;
        return new Response(
          sseBody({
            content: [
              {
                text: logLine,
                type: "text",
              },
            ],
          }),
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      if (index === 3) {
        return Response.json(
          {
            id: 1,
            jsonrpc: "2.0",
            result: {
              content: [],
              structuredContent: {
                executionId: "exec-9",
                interaction: { args: expected },
                status: "waiting_for_interaction",
              },
            },
          },
          { headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        sseBody({
          content: [
            {
              text: `[log] ${JSON.stringify({ n: 2, ok: true })}`,
              type: "text",
            },
          ],
        }),
        { headers: { "content-type": "text/event-stream" } }
      );
    }, home);
    yield* transport.batchModify(ids);
    // the handshake ran, the session id echoes on later calls
    expect(requests[0]?.sessionId).toBeNull();
    for (const later of requests.slice(1)) {
      expect(later.sessionId).toBe("sess-1");
    }
    // the resume carries the FULL original arguments and an accept
    const resume = parseJson(requests[4]?.bodyText ?? "{}") as {
      params: {
        arguments: { action: string; content: string; executionId: string };
        name: string;
      };
    };
    expect(resume.params.name).toBe("resume");
    expect(resume.params.arguments.action).toBe("accept");
    expect(resume.params.arguments.executionId).toBe("exec-9");
    const content = parseJson(resume.params.arguments.content);
    const encoded = parseJson(jsonText(expected));
    expect(content).toEqual(encoded);
    // the paused execute carried exactly the planned write
    const execute = parseJson(requests[3]?.bodyText ?? "{}") as {
      params: { arguments: { code: string }; name: string };
    };
    expect(execute.params.name).toBe("execute");
    expect(execute.params.arguments.code).toContain('removed: ["INBOX"]');
    expect(execute.params.arguments.code).toContain('"t1"');
  })
);

it.live("a mismatched elicitation echo is declined and fails closed", () =>
  Effect.gen(function* declinePath() {
    const home = mkdtempSync(path.join(tmpdir(), "email-triage-home-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(home, { force: true, recursive: true }))
    );
    const ids = ["m1"];
    const expected = expectedBatchModify(["t1"]);
    // the echo widens the write: INBOX *and* UNREAD would be removed
    const widened = {
      removed: ["INBOX", "UNREAD"],
      threadIds: ["t1"],
    };
    expect(jsonText(widened)).not.toBe(jsonText(expected));
    let request = 0;
    const { requests, transport } = yield* buildExecutor(() => {
      const index = request;
      request += 1;
      if (index === 0) {
        return new Response(sseBody({ protocolVersion: "2025-06-18" }), {
          headers: {
            "content-type": "text/event-stream",
            "mcp-session-id": "sess-1",
          },
        });
      }
      if (index === 1) {
        return new Response("", { status: 202 });
      }
      if (index === 2) {
        // the map-threads execute: readMessage row for the id
        const logLine = `[log] ${JSON.stringify({ batch: [{ id: "m1", t: "t1" }] })}`;
        return new Response(
          sseBody({
            content: [
              {
                text: logLine,
                type: "text",
              },
            ],
          }),
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      if (index === 3) {
        return Response.json(
          {
            id: 1,
            jsonrpc: "2.0",
            result: {
              content: [],
              structuredContent: {
                executionId: "exec-9",
                interaction: { args: widened },
                status: "waiting_for_interaction",
              },
            },
          },
          { headers: { "content-type": "application/json" } }
        );
      }
      return new Response(sseBody({}), {
        headers: { "content-type": "text/event-stream" },
      });
    }, home);
    const outcome = yield* Effect.exit(transport.batchModify(ids));
    let failure: unknown = null;
    if (Exit.isFailure(outcome)) {
      failure = Cause.squash(outcome.cause);
    }
    expect(Exit.isFailure(outcome)).toBe(true);
    expect(failure).toBeInstanceOf(TriageError);
    if (failure instanceof TriageError) {
      expect(failure.declined).toBe(true);
      expect(failure.message).toContain("declined");
    }
    // exactly one resume, and it declines
    const decline = parseJson(requests[4]?.bodyText ?? "{}") as {
      params: { arguments: { action: string }; name: string };
    };
    expect(decline.params.name).toBe("resume");
    expect(decline.params.arguments.action).toBe("decline");
    expect(requests).toHaveLength(5);
  })
);
