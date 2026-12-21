import type { SparklineState } from "@homelab/design/Sparkline";

export const maxGapMs = 450_000;

export const historyState = (
  samples: readonly { readonly at: number; readonly value: number }[],
  stale: boolean
) => {
  const ordered = samples.toSorted((left, right) => left.at - right.at);
  const gaps = ordered.slice(1).filter((sample, index) => {
    const previous = ordered[index];
    return previous !== undefined && sample.at - previous.at > maxGapMs;
  }).length;
  let state: SparklineState;
  if (ordered.length === 0) {
    state = stale ? { _tag: "unavailable" } : { _tag: "no-data" };
  } else {
    state = { _tag: "ok", readings: ordered.map((sample) => sample.value) };
  }
  let peak: (typeof ordered)[number] | null = null;
  for (const point of ordered) {
    if (!peak || point.value >= peak.value) {
      peak = point;
    }
  }
  return {
    gaps,
    latestAt: ordered.at(-1)?.at ?? null,
    peak,
    readings: ordered.map((sample) => sample.value),
    stale,
    state,
  };
};

export const historyCaption = (
  stale: boolean,
  state: SparklineState,
  gaps: number,
  latestAt: number | null
): string => {
  if (state._tag === "no-data") {
    return "No samples available.";
  }
  if (state._tag === "unavailable") {
    return "Trend unavailable.";
  }
  const latest =
    latestAt === null
      ? "Time unavailable"
      : new Date(latestAt).toLocaleString(undefined, {
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          month: "short",
          second: "2-digit",
        });
  const status = stale ? "Updates paused · Last sample" : "Last sample";
  const gap = gaps ? ` · ${gaps} sampling ${gaps === 1 ? "gap" : "gaps"}` : "";
  return `${status} ${latest}${gap}`;
};
