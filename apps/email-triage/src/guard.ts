// Deterministic auto-archive guard — an exact port of
// email-classifier-local/predictions/auto_archive.py.
//
// Authority (Gavin, 2026-11-21, verbatim): "I want you to take action for
// super high prob actions. If >.9, you have permission to archive."
// This module turns that grant into code: it reads the classifier's
// output and picks the exact set of messages the authority covers —
// never more. It is a GUARD, not an actor: it never touches Gmail.
//
// Eligibility is decided ENTIRELY here; the pipeline never widens it and
// refuses to execute any plan whose write form is not exactly
// removeLabelIds=["INBOX"]. Anything flagged respond or mark-read is
// protected. The protected-class patterns below are deliberately
// over-inclusive: a false protect only leaves mail in the inbox, a false
// archive removes something Gavin may need.
import { Data, Effect } from "effect";

import type {
  AutoArchiveLogRow,
  ClassifyOutput,
  Gate,
  Plan,
  PlanRow,
  PredictionRow,
  VerifiedRow,
} from "./domain.ts";

// A refusal to log rows that are not verified archives: the log only
// ever records writes that verifiably happened.
export class GuardRefusal extends Data.TaggedError("GuardRefusal")<{
  readonly message: string;
}> {}

export const NEURAL_PREFIX = "neural-";
// strict greater-than
export const P_ARCHIVE_MIN = 0.9;
// strict less-than
export const P_RESPOND_MAX = 0.05;
export const DEFAULT_CAP = 50;

// Protected classes: [name, pattern] over "from | subject | snippet".
// Over-inclusive on purpose — see the module docstring. The patterns are
// copied verbatim from the Python source (case-insensitive there via
// re.I, here via the "i" flag); keep both in sync.
const PROTECTED_TEXT: readonly (readonly [string, RegExp])[] = [
  [
    "security",
    /security alert|suspicious|phish|\bscam\b|sign[- ]?in|signed in|log[ -]?in|logged in|verification code|verify (?:your|this|identity|email|account)|one[- ]time (?:code|passcode|password)|2[- ]?fa|two[- ]factor|\bpasscode|\bpassword|reset (?:your|my) (?:password|passcode)|authenticate|authorization code|unusual (?:activity|sign[- ]?in|location)|new device|access (?:attempt|request|granted|denied)|confirm (?:your|the) (?:identity|account|email)|\botp\b|don'?t recognize|account (?:recovery|locked|disabled|compromised|on hold)|protect (?:your|the) account|accounts\.google\.com|appleid\.apple\.com|login\.microsoft|1password|okta\.com|security@|@accounts\.|id\.apple\.com|personal access token|\baccess tokens?\b|\bapi[_ -]?keys?\b|\bssh keys?\b|token (?:has been|was) (?:added|created|generated|revoked|expired|renewed)|credentials? (?:were|was|are|have been)? ?(?:added|created|rotated|exposed|leaked|compromised|reset)|passwords? (?:detected|exposed|leaked|compromised|found)|secret scanning|key rotation|signing key/iu,
  ],
  [
    "shipping",
    /\bships?\b|\bshipping\b|\bshipped\b|\bshipment\b|out for delivery|\bdelivered\b|\bdeliveries\b|\bdelivery\b|in transit|arriving|on its way|\bpackage\b|\bparcel\b|tracking (?:number|#|\bcode\b)|\busps\b|\bups\b|fedex|\bdhl\b|ontrac|lasership|postal|carrier facility|delivery attempt|drop[ -]?off|pick[ -]?up (?:your|the|point|location)|return (?:window|label|request)|customs|\bcourier\b/iu,
  ],
  [
    "receipt",
    /\breceipts?\b|your order|order (?:confirmation|#|number|placed|summary|update)|\binvoices?\b|payment (?:received|confirmed|failed|declined|method|updated|successful|due|reminder)|\bpaid\b|purchased|purchase (?:confirmation|complete|receipt)|transaction (?:id|receipt|complete|#)|\bstatements?\b|\bbilling\b|renewal|renewed|\bcharged\b|\brefunds?\b|thank (?:you|you again) for your order/iu,
  ],
  [
    "calendar",
    /calendar-notification|\binvitations?\b|invited you|\brsvp\b|event (?:invite|invitation|update|starting|reminder|declined|accepted|schedule)|calendar (?:invite|event|reminder)|updated invitation|\bics\b/iu,
  ],
  [
    "travel",
    /\breservations?\b|\bitinerar(?:y|ies)\b|\bbookings?\b|check[ -]?ins?\b|\bflights?\b|\bhotels?\b|\brentals?\b|airlines?\b|boarding pass|airport|booked (?:your|a)|\btrips?\b/iu,
  ],
  ["govdash", /govdash/iu],
];

// Python's _num: a number stays, anything else (including booleans) is
// missing.
const num = (value: unknown): number | null =>
  typeof value === "number" ? value : null;

// Python truthiness for the probabilities mapping: missing, null or an
// empty mapping all read as "no probabilities" (prediction_failed).
// Most confident first; stable tie-break on message id, the Python
// guard's (-(p_archive or 0.0), str(id)) sort key.
const byConfidence = (a: PlanRow, b: PlanRow): number => {
  const pa = -(a.p_archive ?? 0);
  const pb = -(b.p_archive ?? 0);
  if (pa !== pb) {
    return pa - pb;
  }
  if (a.id < b.id) {
    return -1;
  }
  return a.id > b.id ? 1 : 0;
};

const blankProbabilities = (
  probabilities: PredictionRow["probabilities"]
): boolean => {
  if (probabilities === undefined || probabilities === null) {
    return true;
  }
  return Object.keys(probabilities).length === 0;
};

const text = (row: PredictionRow): string =>
  [row.from, row.subject, row.snippet].map((part) => part ?? "").join(" | ");

// A prediction entry is any non-array object, exactly the Python guard's
// isinstance(p, dict) test; its fields are all optional like entry.get().
export const isPredictionRow = (
  candidate: unknown
): candidate is PredictionRow =>
  typeof candidate === "object" &&
  candidate !== null &&
  !Array.isArray(candidate);

/** Return [eligible, reason] for one classify stdout entry. */
export const evaluate = (entry: PredictionRow): readonly [boolean, string] => {
  if (entry.failed === true || blankProbabilities(entry.probabilities)) {
    return [false, "prediction_failed"];
  }
  const probabilities = entry.probabilities ?? {};
  const pArchive = num(probabilities.archive);
  const pRespond = num(probabilities.respond);
  if (pArchive === null || pRespond === null) {
    return [false, "probabilities_missing"];
  }
  if (!(entry.model_version ?? "").startsWith(NEURAL_PREFIX)) {
    return [false, "classical_row"];
  }
  if (entry.predicted !== "archive") {
    // Python renders a missing prediction as "None" in the reason string;
    // keep the skip reasons byte-identical for cross-checks.
    const predicted =
      entry.predicted === null || entry.predicted === undefined
        ? "None"
        : entry.predicted;
    return [false, `flagged:${predicted}`];
  }
  if (!(pArchive > P_ARCHIVE_MIN)) {
    return [false, `p_archive<=${P_ARCHIVE_MIN}`];
  }
  if (!(pRespond < P_RESPOND_MAX)) {
    return [false, `p_respond>=${P_RESPOND_MAX}`];
  }
  const joined = text(entry);
  for (const [name, pattern] of PROTECTED_TEXT) {
    if (pattern.test(joined)) {
      return [false, `protected:${name}`];
    }
  }
  return [true, "ok"];
};

/** Day-level model gate plus the briefing note when auto-archive is off. */
export const gateStatus = (
  classifyOutput: ClassifyOutput
): readonly [Gate, string | null] => {
  if (classifyOutput.ok !== true || classifyOutput.degraded === true) {
    return [
      "degraded",
      "Classifier degraded or unreachable this run -- no auto-archive; " +
        "briefing renders as without the classifier.",
    ];
  }
  const preds = classifyOutput.predictions.filter(isPredictionRow);
  const scored = preds.filter((p) => p.failed !== true);
  if (scored.length === 0) {
    return [
      "no_predictions",
      "No predictions completed this run -- no auto-archive.",
    ];
  }
  const neural = scored.filter((p) =>
    (p.model_version ?? "").startsWith(NEURAL_PREFIX)
  );
  if (neural.length === 0) {
    return [
      "classical_fallback",
      "Classifier served the classical fallback today -- auto-archive " +
        "skipped (only the neural model's calibrated probability " +
        "qualifies).",
    ];
  }
  if (neural.length < scored.length) {
    return [
      "mixed",
      "Mixed model eras in today's batch -- only neural-scored rows " +
        "were eligible; classical-fallback rows were skipped.",
    ];
  }
  return ["neural", null];
};

/** Build the deterministic auto-archive plan from the classifier output. */
export const plan = (classifyOutput: ClassifyOutput, cap: number): Plan => {
  const [gate, note] = gateStatus(classifyOutput);
  const entries = classifyOutput.predictions.filter(
    (p): p is PredictionRow =>
      isPredictionRow(p) && p.id !== undefined && p.id !== ""
  );
  const qualifying: PlanRow[] = [];
  const skipped: PlanRow[] = [];
  for (const entry of entries) {
    const probabilities = entry.probabilities ?? {};
    const row: PlanRow = {
      from: entry.from ?? "",
      id: entry.id ?? "",
      model_version: entry.model_version ?? null,
      p_archive: num(probabilities.archive),
      p_respond: num(probabilities.respond),
      predicted: entry.predicted ?? null,
      subject: entry.subject ?? "",
    };
    const [eligible, reason] = evaluate(entry);
    if (eligible) {
      qualifying.push(row);
    } else {
      skipped.push({ ...row, reason });
    }
  }

  // Most confident first; stable tie-break on message id.
  qualifying.sort(byConfidence);
  const deferred = qualifying.slice(cap);
  const kept = qualifying.slice(0, cap);

  const out: Plan = {
    briefing_note: note,
    cap,
    gate,
    model_version: classifyOutput.model_version ?? null,
    ok: true,
    qualifying: kept,
    skipped,
    total: entries.length,
    write: { keep: ["UNREAD"], removeLabelIds: ["INBOX"] },
  };
  if (deferred.length > 0) {
    return {
      ...out,
      deferred_over_cap: deferred.map((row) => ({
        ...row,
        reason: "over_cap",
      })),
    };
  }
  return out;
};

/** Shape verified archives into prediction-log rows, or refuse. */
export const autoArchiveLogRows = (
  verified: readonly VerifiedRow[],
  ts: string
): Effect.Effect<readonly AutoArchiveLogRow[], GuardRefusal> =>
  Effect.gen(function* shapeRows() {
    const rows: AutoArchiveLogRow[] = [];
    for (const item of verified) {
      if (!item.id) {
        return yield* new GuardRefusal({
          message: "log input rows need an id",
        });
      }
      if (item.verified !== true) {
        return yield* new GuardRefusal({
          message: `refusing to log unverified row ${item.id}`,
        });
      }
      if (item.predicted !== "archive") {
        return yield* new GuardRefusal({
          message: `refusing to log non-archive row ${item.id}`,
        });
      }
      rows.push({
        auto_archive: true,
        confidence: item.confidence ?? null,
        from: item.from,
        message_id: item.id,
        model_version: item.model_version ?? null,
        p_archive: item.p_archive ?? null,
        p_respond: item.p_respond ?? null,
        predicted: "archive",
        subject: item.subject,
        ts,
        verified: true,
        write: "remove_INBOX_keep_UNREAD",
      });
    }
    return rows;
  });
