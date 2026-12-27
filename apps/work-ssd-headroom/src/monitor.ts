import { Effect, Schema } from "effect";

export const claims = [
  "data-work-t3code-ssd",
  "t3state-work-t3code-ssd",
] as const;
export const gib = 1024 ** 3;
const freshness = 300;
const reminder = 3_600_000;
const knownStatus = Schema.Literals(["healthy", "warning", "critical"]);
const status = Schema.Union([knownStatus, Schema.Literal("unknown")]);
const persistedState = Schema.NullOr(
  Schema.Struct({
    lastKnown: Schema.NullOr(knownStatus),
    notifiedAt: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    status,
  })
);
export type AlarmState = typeof persistedState.Type;
type Status = typeof status.Type;
export const decodeState = Schema.decodeUnknownOption(
  Schema.fromJsonString(persistedState)
);

export const query = `kubelet_volume_stats_available_bytes{job="kubelet",namespace="work",node="agent-1",persistentvolumeclaim=~"${claims.join("|")}"}[${freshness}s]`;
const matrix = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        metric: Schema.Struct({
          job: Schema.Literal("kubelet"),
          namespace: Schema.Literal("work"),
          node: Schema.Literal("agent-1"),
          persistentvolumeclaim: Schema.Literals(claims),
        }),
        values: Schema.Array(Schema.Tuple([Schema.Finite, Schema.String])),
      })
    ),
    resultType: Schema.Literal("matrix"),
  }),
  status: Schema.Literal("success"),
});

export const availableBytes = (
  response: unknown,
  now: number
): number | null => {
  const result = Schema.decodeUnknownOption(matrix)(response);
  if (
    result._tag === "None" ||
    result.value.data.result.length !== claims.length
  ) {
    return null;
  }
  const samples = new Map<string, number>();
  for (const series of result.value.data.result) {
    const sample = series.values.at(-1);
    const claim = series.metric.persistentvolumeclaim;
    if (sample === undefined || samples.has(claim)) {
      return null;
    }
    const [timestamp, raw] = sample;
    const value = Number(raw);
    if (
      !Number.isFinite(timestamp) ||
      timestamp > now / 1000 ||
      now / 1000 - timestamp > freshness ||
      raw.trim() === "" ||
      !Number.isFinite(value) ||
      value < 0
    ) {
      return null;
    }
    samples.set(claim, value);
  }
  const values = [...samples.values()];
  return Math.max(...values) - Math.min(...values) <= gib
    ? Math.min(...values)
    : null;
};

export const classify = (bytes: number | null, prior: AlarmState): Status => {
  if (bytes === null) {
    return "unknown";
  }
  if (bytes < 30 * gib) {
    return "critical";
  }
  if (bytes < 45 * gib) {
    return "warning";
  }
  if (bytes < 47 * gib) {
    return prior?.lastKnown ?? "healthy";
  }
  return "healthy";
};

export type Failure =
  | "configuration"
  | "credentials"
  | "state-missing"
  | "state-unauthorized"
  | "state-conflict"
  | "state-invalid"
  | "state-unavailable"
  | "telemetry"
  | "delivery"
  | "delivery-rejected";

export interface Monitor {
  readonly clock: () => number;
  readonly read: Effect.Effect<{ state: AlarmState; version: string }, Failure>;
  readonly measure: (now: number) => Effect.Effect<number | null>;
  readonly publish: (status: Status) => Effect.Effect<void, Failure>;
  readonly save: (
    state: NonNullable<AlarmState>,
    version: string
  ) => Effect.Effect<void, Failure>;
}

export const run = (monitor: Monitor) =>
  Effect.gen(function* runMonitor() {
    const { state, version } = yield* monitor.read;
    const now = monitor.clock();
    const bytes = yield* monitor.measure(now);
    const current = classify(bytes, state);
    const previous = state?.status ?? "healthy";
    if (
      current === previous &&
      (current === "healthy" ||
        (state !== null && now - state.notifiedAt < reminder))
    ) {
      return { notified: false, status: current };
    }
    yield* monitor.publish(current);
    yield* monitor.save(
      {
        lastKnown: current === "unknown" ? (state?.lastKnown ?? null) : current,
        notifiedAt: monitor.clock(),
        status: current,
      },
      version
    );
    return { notified: true, status: current };
  });
