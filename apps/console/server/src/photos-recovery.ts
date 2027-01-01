import { Schema } from "effect";

const attempt = Schema.Struct({
  finished: Schema.Int,
  passed: Schema.Boolean,
  point: Schema.NullOr(Schema.Int),
  seconds: Schema.optionalKey(Schema.Int),
});
const history = Schema.Struct({
  last_pass: Schema.NullOr(attempt),
  recent: Schema.Array(attempt),
});
const destination = Schema.Struct({ backup: history, drill: history });
const summary = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.Literal(1),
    local: destination,
    observed_at: Schema.Int,
    offsite: destination,
  })
);
const day = 86_400;
const unknown = { state: "unknown" } as const;

const validAttempt = (
  item: typeof attempt.Type,
  observed: number,
  drill: boolean
) => {
  const duration = item.seconds ?? 0;
  return (
    item.finished > duration &&
    item.finished <= observed &&
    (drill ? duration > 0 : item.seconds === undefined) &&
    (item.point === null
      ? !item.passed
      : item.point > 0 && item.point <= item.finished - duration)
  );
};

const validHistory = (
  data: typeof history.Type,
  observed: number,
  drill: boolean
) => {
  const { recent, last_pass: last } = data;
  if (
    recent.length > 7 ||
    !recent.every(
      (item, i) =>
        validAttempt(item, observed, drill) &&
        item.finished < (recent[i - 1]?.finished ?? Number.POSITIVE_INFINITY)
    )
  ) {
    return false;
  }
  const success = recent.find((item) => item.passed);
  if (!last) {
    return !success;
  }
  if (!last.passed || !validAttempt(last, observed, drill)) {
    return false;
  }
  // The recorder preserves an older pass only outside a full seven-attempt window.
  return success
    ? success.finished === last.finished &&
        success.point === last.point &&
        success.seconds === last.seconds
    : recent.length === 7 && last.finished < (recent.at(-1)?.finished ?? 0);
};

const project = ({ backup, drill }: typeof destination.Type, now: number) => {
  const point = backup.last_pass?.point ?? null;
  const tested = drill.last_pass?.finished ?? null;
  return {
    backupFailed: backup.recent[0]?.passed === false,
    drillFailed: drill.recent[0]?.passed === false,
    outcomes: backup.recent.map((item) => item.passed).toReversed(),
    overdue: point !== null && now - point > day,
    point,
    retest: tested !== null && now - tested > 90 * day,
    tested,
  };
};

export const recoveryFrom = (raw: string | null, now: number) => {
  if (raw === null) {
    return unknown;
  }
  const decoded = Schema.decodeResult(summary)(raw);
  if (decoded._tag === "Failure") {
    return unknown;
  }
  const { local, offsite, observed_at: observed } = decoded.success;
  if (
    observed <= 0 ||
    observed > now ||
    ![local, offsite].every(
      (data) =>
        validHistory(data.backup, observed, false) &&
        validHistory(data.drill, observed, true)
    )
  ) {
    return unknown;
  }
  if (now - observed > 900) {
    return { observedAt: observed, state: "stale" } as const;
  }
  return {
    local: project(local, now),
    observedAt: observed,
    offsite: project(offsite, now),
    state: "reported",
  } as const;
};
