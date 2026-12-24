// Guard tests. The seven classify-output fixtures mirror the required
// cross-check matrix; each golden python-plan-N.json is the unedited
// stdout of the REAL Python guard:
//
//   python3 .../email-classifier-local/predictions/auto_archive.py \
//       plan fixture-N.json [--cap K] > python-plan-N.json
//
// so `toEqual` against the golden is a byte-level agreement between
// this port and the Python guard on gate, qualifying ids and their
// order, per-row skip reasons, cap/deferred semantics and the briefing
// notes. No network: fixtures only.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { PredictionRow } from "../src/domain.ts";
import { decodeClassifyOutput } from "../src/domain.ts";
import {
  autoArchiveLogRows,
  DEFAULT_CAP,
  evaluate,
  gateStatus,
  NEURAL_PREFIX,
  P_ARCHIVE_MIN,
  P_RESPOND_MAX,
  plan,
} from "../src/guard.ts";

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf-8")
  );

// Pure helpers: JSON round-trips live outside Effect code.
const jsonText = (value: unknown): string => JSON.stringify(value);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// A minimal healthy neural row; each test overrides what it probes.
const row = (overrides: Partial<PredictionRow>): PredictionRow => ({
  confidence: 0.99,
  failed: false,
  from: "digest@weekly-roundup.test",
  id: "msg-x",
  labelIds: ["INBOX", "UNREAD"],
  model_version: "neural-v4",
  predicted: "archive",
  probabilities: { archive: 0.99, "mark-read": 0.006, respond: 0.004 },
  snippet: "Ten links we loved this week.",
  subject: "Your weekly roundup",
  ...overrides,
});

const CROSS_CHECKS: readonly {
  readonly cap: number;
  readonly fixture: string;
  readonly golden: string;
}[] = [
  { cap: DEFAULT_CAP, fixture: "fixture-1.json", golden: "python-plan-1.json" },
  { cap: DEFAULT_CAP, fixture: "fixture-2.json", golden: "python-plan-2.json" },
  { cap: DEFAULT_CAP, fixture: "fixture-3.json", golden: "python-plan-3.json" },
  { cap: DEFAULT_CAP, fixture: "fixture-4.json", golden: "python-plan-4.json" },
  { cap: DEFAULT_CAP, fixture: "fixture-5.json", golden: "python-plan-5.json" },
  { cap: 2, fixture: "fixture-6.json", golden: "python-plan-6.json" },
  { cap: DEFAULT_CAP, fixture: "fixture-7.json", golden: "python-plan-7.json" },
];

it("the constants match the Python guard exactly", () => {
  expect(NEURAL_PREFIX).toBe("neural-");
  expect(P_ARCHIVE_MIN).toBe(0.9);
  expect(P_RESPOND_MAX).toBe(0.05);
  expect(DEFAULT_CAP).toBe(50);
});

it.live("the ported plan matches the real Python plan on every fixture", () =>
  Effect.gen(function* crossCheck() {
    for (const { cap, fixture: name, golden } of CROSS_CHECKS) {
      const output = yield* decodeClassifyOutput(fixture(name));
      const tsPlan = plan(output, cap);
      // serialize first so key order never matters, only content
      expect(parseJson(jsonText(tsPlan))).toEqual(fixture(golden));
    }
  })
);

it.live("fixture 1: the qualifying newsletter is the only plan row", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-1.json"));
    const result = plan(output, DEFAULT_CAP);
    expect(result.gate).toBe("neural");
    expect(result.briefing_note).toBeNull();
    expect(result.qualifying.map((entry) => entry.id)).toEqual(["msg-1001"]);
    expect(result.skipped).toEqual([]);
    expect(result.deferred_over_cap).toBeUndefined();
  })
);

it.live("fixture 2: a security-pattern message never auto-archives", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-2.json"));
    const result = plan(output, DEFAULT_CAP);
    expect(result.gate).toBe("neural");
    expect(result.qualifying).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.id).toBe("msg-2002");
    expect(result.skipped[0]?.reason).toBe("protected:security");
  })
);

it.live("fixture 3: p_respond 0.06 skips as p_respond>=0.05", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-3.json"));
    const result = plan(output, DEFAULT_CAP);
    expect(result.skipped[0]?.reason).toBe("p_respond>=0.05");
    expect(result.skipped[0]?.p_respond).toBe(0.06);
  })
);

it.live("fixture 4: a predicted respond row is protected", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-4.json"));
    const result = plan(output, DEFAULT_CAP);
    expect(result.skipped[0]?.reason).toBe("flagged:respond");
  })
);

it.live("fixture 5: a classical row skips and flips the day gate", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-5.json"));
    const [gate, note] = gateStatus(output);
    expect(gate).toBe("classical_fallback");
    expect(note).toBe(
      "Classifier served the classical fallback today -- auto-archive " +
        "skipped (only the neural model's calibrated probability " +
        "qualifies)."
    );
    const result = plan(output, DEFAULT_CAP);
    expect(result.gate).toBe("classical_fallback");
    expect(result.skipped[0]?.reason).toBe("classical_row");
    expect(result.qualifying).toEqual([]);
  })
);

it.live("fixture 6: cap 2 sorts by p_archive and defers the third", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-6.json"));
    const result = plan(output, 2);
    expect(result.cap).toBe(2);
    expect(result.qualifying.map((entry) => entry.id)).toEqual([
      "msg-6007",
      "msg-6008",
    ]);
    expect(result.deferred_over_cap).toHaveLength(1);
    expect(result.deferred_over_cap?.[0]?.id).toBe("msg-6006");
    expect(result.deferred_over_cap?.[0]?.reason).toBe("over_cap");
    // deferred rows carry no other reason but over_cap
    expect(result.skipped).toEqual([]);
  })
);

it.live("fixture 7: a failed prediction skips as prediction_failed", () =>
  Effect.gen(function* () {
    const output = yield* decodeClassifyOutput(fixture("fixture-7.json"));
    const result = plan(output, DEFAULT_CAP);
    expect(result.gate).toBe("no_predictions");
    expect(result.skipped[0]?.reason).toBe("prediction_failed");
    expect(result.qualifying).toEqual([]);
  })
);

it("the probability thresholds are strict, like the Python guard", () => {
  expect(
    evaluate(
      row({
        probabilities: { archive: 0.9, "mark-read": 0.096, respond: 0.004 },
      })
    )
  ).toEqual([false, "p_archive<=0.9"]);
  expect(
    evaluate(
      row({
        probabilities: { archive: 0.91, "mark-read": 0.941, respond: 0.05 },
      })
    )
  ).toEqual([false, "p_respond>=0.05"]);
  expect(
    evaluate(
      row({
        probabilities: { archive: 0.91, "mark-read": 0.041, respond: 0.049 },
      })
    )
  ).toEqual([true, "ok"]);
  // a classical model_version never qualifies, whatever the numbers
  expect(evaluate(row({ model_version: "tfidf-v1.5" }))).toEqual([
    false,
    "classical_row",
  ]);
  // anything flagged respond or mark-read is protected
  expect(evaluate(row({ predicted: "respond" }))).toEqual([
    false,
    "flagged:respond",
  ]);
  expect(evaluate(row({ predicted: "mark-read" }))).toEqual([
    false,
    "flagged:mark-read",
  ]);
  // missing or empty probabilities read as prediction_failed
  expect(evaluate(row({ failed: true, probabilities: null }))).toEqual([
    false,
    "prediction_failed",
  ]);
  expect(evaluate(row({ probabilities: {} }))).toEqual([
    false,
    "prediction_failed",
  ]);
  // probabilities without the two calibrated numbers cannot qualify
  expect(evaluate(row({ probabilities: { "mark-read": 1 } }))).toEqual([
    false,
    "probabilities_missing",
  ]);
});

it("every protected class catches its own bait over from|subject|snippet", () => {
  const baits: readonly [string, string][] = [
    ["security", "A new device signed in to your account"],
    ["shipping", "Your package is out for delivery"],
    ["receipt", "Invoice for your recent purchase"],
    ["calendar", "Invitation: roadmap sync at noon"],
    ["travel", "Your itinerary and boarding pass"],
    ["govdash", "GovDash weekly export ready"],
  ];
  for (const [name, text] of baits) {
    expect(evaluate(row({ subject: text }))).toEqual([
      false,
      `protected:${name}`,
    ]);
  }
});

it.live(
  "verified archives shape into prediction-log rows, refusals refuse",
  () =>
    Effect.gen(function* logRows() {
      const ts = "2026-12-24T08:01:02-05:00";
      const shaped = yield* autoArchiveLogRows(
        [
          {
            confidence: 0.99,
            from: "digest@weekly-roundup.test",
            id: "msg-1001",
            model_version: "neural-v4",
            p_archive: 0.99,
            p_respond: 0.004,
            predicted: "archive",
            subject: "Your weekly roundup",
            verified: true,
          },
        ],
        ts
      );
      expect(shaped).toEqual([
        {
          auto_archive: true,
          confidence: 0.99,
          from: "digest@weekly-roundup.test",
          message_id: "msg-1001",
          model_version: "neural-v4",
          p_archive: 0.99,
          p_respond: 0.004,
          predicted: "archive",
          subject: "Your weekly roundup",
          ts,
          verified: true,
          write: "remove_INBOX_keep_UNREAD",
        },
      ]);
      // unverified rows are refused (the cast is the point: the row is
      // deliberately malformed to prove the guard refuses it at runtime)
      const unverified = yield* Effect.flip(
        autoArchiveLogRows(
          [
            {
              confidence: 0.99,
              from: "x@y.test",
              id: "msg-9",
              model_version: "neural-v4",
              p_archive: 0.99,
              p_respond: 0.004,
              predicted: "archive",
              subject: "s",
              verified: false,
            } as never as Parameters<typeof autoArchiveLogRows>[0][number],
          ],
          ts
        )
      );
      expect(unverified.message).toContain("refusing to log unverified row");
      // non-archive rows are refused
      const nonArchive = yield* Effect.flip(
        autoArchiveLogRows(
          [
            {
              confidence: 0.72,
              from: "x@y.test",
              id: "msg-10",
              model_version: "neural-v4",
              p_archive: 0.11,
              p_respond: 0.72,
              predicted: "respond",
              subject: "s",
              verified: true,
            },
          ] satisfies Parameters<typeof autoArchiveLogRows>[0],
          ts
        )
      );
      expect(nonArchive.message).toContain("refusing to log non-archive row");
    })
);
