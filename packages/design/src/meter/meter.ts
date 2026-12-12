import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { StatusKind } from "../status.ts";

// A reading is a finite fraction of capacity: data, not a formatted
// percentage. The caller decides whether it is present; the meter never
// turns an absence into zero.
export const MeterReading = Schema.Finite;
export type MeterReading = typeof MeterReading.Type;

// A threshold may also be unknown: a caller can know a reading exists
// without yet knowing how to classify it.
export type MeterStatus = StatusKind | "unknown";

// Thresholds are escalation points, not fill colours. The value lands in
// the segment above the highest threshold it reaches; below every
// threshold the meter stays neutral, and above the top it keeps the top
// status rather than inventing a new one.
export interface MeterThreshold {
  readonly at: number;
  readonly status: MeterStatus;
}

export interface MeterOptions {
  readonly label: string;
  readonly thresholds: readonly MeterThreshold[];
  readonly value?: MeterReading | undefined;
}

const STATUS_COLOUR: Readonly<Record<MeterStatus, string>> = {
  danger: "var(--danger)",
  info: "var(--info)",
  neutral: "var(--fg-subtle)",
  ok: "var(--ok)",
  unknown: "var(--fg-muted)",
  warn: "var(--warn)",
};

const statusAt = (
  value: number,
  thresholds: readonly MeterThreshold[]
): MeterStatus => {
  let status: MeterStatus = "neutral";
  for (const { at, status: thresholdStatus } of thresholds.toSorted(
    (left, right) => left.at - right.at
  )) {
    if (at > value) {
      break;
    }
    status = thresholdStatus;
  }
  return status;
};

// The number is the same reading the bar draws, in the unit the eye
// understands. Negative and over-full readings keep their real value: a
// clamp here would hide a caller bug behind a plausible number.
const percentText = (value: MeterReading): string =>
  `${Math.round(value * 100)}%`;

const style = (...parts: readonly string[]): string => parts.join(";");

// The bar is drawn inline so the primitive owns its shape without a
// stylesheet of its own; every size and colour still comes from tokens.
export const Meter = <M>(h: Html.H<M>, options: MeterOptions) => {
  const { label, thresholds, value } = options;
  if (value === undefined) {
    return h.span
      .attrs({ "data-status": "unknown" })
      .class("muted meter-unavailable")
      .children("Unavailable");
  }
  const status = statusAt(value, thresholds);
  const valueText = percentText(value);
  return h.div
    .attrs({
      "aria-label": label,
      "aria-valuemax": "1",
      "aria-valuemin": "0",
      "aria-valuenow": String(value),
      "aria-valuetext": valueText,
      "data-overfull": value > 1 ? "true" : "false",
      "data-status": status,
      role: "meter",
      style: style("display:flex", "align-items:center", "gap:var(--s2)"),
    })
    .class("meter")
    .children(
      h.div
        .attrs({
          style: style(
            "position:relative",
            "flex:1",
            "min-width:var(--s8)",
            "height:var(--s2)",
            "background:var(--surface-muted)",
            "border-radius:var(--r-full)"
          ),
        })
        .class("meter-track")
        .children(
          h.div
            .attrs({
              "data-status": status,
              style: style(
                "position:absolute",
                "inset-block:0",
                "inset-inline-start:0",
                `width:${value * 100}%`,
                `background:${STATUS_COLOUR[status]}`,
                "border-radius:var(--r-full)"
              ),
            })
            .class("meter-fill")
        ),
      h.span.class("data meter-value").children(valueText)
    );
};
