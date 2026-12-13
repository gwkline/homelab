import type { SparklineState } from "@homelab/design/Sparkline";

export const historyState = (
  samples: readonly { readonly at: number; readonly value: number }[],
  stale: boolean
) => {
  const ordered = samples.toSorted((left, right) => left.at - right.at);
  const gaps = ordered.slice(1).filter((sample, index) => {
    const previous = ordered[index];
    return previous !== undefined && sample.at - previous.at > 450_000;
  }).length;
  let state: SparklineState;
  if (ordered.length === 0) {
    state = stale ? { _tag: "unavailable" } : { _tag: "no-data" };
  } else {
    state = { _tag: "ok", readings: ordered.map((sample) => sample.value) };
  }
  return {
    gaps,
    latestAt: ordered.at(-1)?.at ?? null,
    readings: ordered.map((sample) => sample.value),
    stale,
    state,
  };
};

export const historyCaption = (
  label: string,
  stale: boolean,
  state: SparklineState,
  gaps: number
): string => {
  if (label === "Disk") {
    return "History unavailable: no cluster capacity denominator is available for the existing disk readings.";
  }
  if (stale) {
    return "Trend query failed; showing the last successful samples.";
  }
  if (state._tag === "no-data") {
    return "No samples available.";
  }
  if (state._tag === "unavailable") {
    return "Trend unavailable.";
  }
  if (gaps > 0) {
    const countLabel = gaps === 1 ? "sampling gap" : "sampling gaps";
    return `Percent of total cluster capacity. ${gaps} ${countLabel}; line connects available points.`;
  }
  return "Percent of total cluster capacity.";
};

export const diskHistoryState: SparklineState = { _tag: "unavailable" };
