import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { StatusKind } from "../status.ts";

// A reading is a finite quantity in the caller's own unit (bytes, cores,
// milli-cores). It is data, never a formatted share; the primitive is the
// only place that turns it into a fraction of the total.
export const CapacityReading = Schema.Finite;
export type CapacityReading = typeof CapacityReading.Type;

// The total is the bar's denominator, so it must be positive: a zero or
// negative capacity cannot express a share. The check refuses that value
// at the boundary rather than clamping it into a plausible one.
export const CapacityTotal = Schema.Finite.check(Schema.isGreaterThan(0));
export type CapacityTotal = typeof CapacityTotal.Type;

// The capacity the bar draws. Each of the three segments is optional
// because a source may know the total without knowing one of the
// readings; an absent reading is absent, never a zero the primitive
// invented. The total is required for the same reason it is checked: the
// segments only mean something as shares of it.
export const Capacity = Schema.Struct({
  free: Schema.optional(CapacityReading),
  reserved: Schema.optional(CapacityReading),
  total: CapacityTotal,
  used: Schema.optional(CapacityReading),
});
export type Capacity = typeof Capacity.Type;

// A threshold is where the used segment starts wearing a status colour:
// an escalation point, not a fill rule. Reusing the shared status
// vocabulary keeps this primitive and the Meter speaking one language.
export interface CapacityThreshold {
  readonly at: number;
  readonly status: StatusKind;
}

export interface CapacityBarOptions {
  readonly capacity: Capacity;
  readonly label: string;
  readonly thresholds?: readonly CapacityThreshold[] | undefined;
}

const SEGMENTS = [
  { key: "used", word: "Used" },
  { key: "reserved", word: "Reserved" },
  { key: "free", word: "Free" },
] as const;

type SegmentKey = (typeof SEGMENTS)[number]["key"];

// The words always sit beside the numbers, so the bar's colour is never
// the only carrier of a meaning.
const ABSENT = "—";

interface LegendEntry {
  readonly absent: boolean;
  readonly key: SegmentKey;
  readonly status: StatusKind | undefined;
  readonly valueText: string;
  readonly word: string;
}

interface DrawnSegment {
  readonly key: SegmentKey;
  readonly status: StatusKind | undefined;
  // The percentage the segment truly occupies. Never rounded or capped:
  // an over-full capacity shows the caller's real share.
  readonly width: number;
}

const percentText = (share: number): string => `${Math.round(share * 100)}%`;

// A share exists only when the reading and a positive total both do. A
// missing reading is the caller's honest absence; a non-positive total
// cannot express a share at all, so the segment is not drawn.
const shareOf = (
  reading: CapacityReading | undefined,
  total: CapacityTotal
): number | undefined =>
  reading === undefined || total <= 0 ? undefined : reading / total;

// The value lands in the segment above the highest threshold it reaches.
// Below every threshold there is no status, so used keeps its own colour
// instead of borrowing reserved's neutral.
const statusAt = (
  share: number,
  thresholds: readonly CapacityThreshold[]
): StatusKind | undefined => {
  let status: StatusKind | undefined;
  for (const { at, status: thresholdStatus } of thresholds.toSorted(
    (left, right) => left.at - right.at
  )) {
    if (at > share) {
      break;
    }
    status = thresholdStatus;
  }
  return status;
};

const statusAttrs = (
  status: StatusKind | undefined
): Readonly<Record<string, string>> =>
  status === undefined ? {} : { "data-status": status };

export const CapacityBar = <M>(h: Html.H<M>, options: CapacityBarOptions) => {
  const { capacity, label, thresholds } = options;
  const usedShare = shareOf(capacity.used, capacity.total);
  const usedStatus =
    thresholds === undefined || usedShare === undefined
      ? undefined
      : statusAt(usedShare, thresholds);
  const statusFor = (key: SegmentKey): StatusKind | undefined =>
    key === "used" ? usedStatus : undefined;

  const legend: readonly LegendEntry[] = SEGMENTS.map((segment) => {
    const reading = capacity[segment.key];
    const share = shareOf(reading, capacity.total);
    return {
      absent: reading === undefined,
      key: segment.key,
      status: statusFor(segment.key),
      valueText: share === undefined ? ABSENT : percentText(share),
      word: segment.word,
    };
  });

  const drawn: readonly DrawnSegment[] = SEGMENTS.flatMap((segment) => {
    const share = shareOf(capacity[segment.key], capacity.total);
    return share === undefined
      ? []
      : [
          {
            key: segment.key,
            status: statusFor(segment.key),
            width: share * 100,
          },
        ];
  });

  // Segments exceeding the total are the caller's bug. The bar renders
  // their true widths and numbers, and marks the track over-full; a clamp
  // here would hide the bug behind a plausible bar.
  const present = SEGMENTS.reduce(
    (sum, segment) => sum + (capacity[segment.key] ?? 0),
    0
  );
  const overfull = capacity.total <= 0 || present > capacity.total;

  return h.div
    .attrs({ "aria-label": label, role: "group" })
    .class("capacity")
    .children(
      h.div
        .attrs({
          "aria-hidden": "true",
          "data-overfull": overfull ? "true" : "false",
        })
        .class("capacity-track")
        .children(
          drawn.map((segment) =>
            h.span
              .attrs({
                ...statusAttrs(segment.status),
                "data-segment": segment.key,
                style: `width:${segment.width}%`,
              })
              .class("capacity-segment")
          )
        ),
      h.ul.class("capacity-legend").children(
        legend.map((entry) =>
          h.li
            .attrs({
              ...statusAttrs(entry.status),
              "data-absent": entry.absent ? "true" : "false",
              "data-segment": entry.key,
            })
            .class("capacity-item")
            .children(
              h.span.attrs({ "aria-hidden": "true" }).class("capacity-swatch"),
              h.span.class("capacity-word").children(entry.word),
              h.span.class("data capacity-value").children(entry.valueText),
              ...(entry.status === undefined
                ? []
                : [
                    h.span
                      .attrs({ "data-status": entry.status })
                      .class("capacity-status")
                      .children(entry.status),
                  ])
            )
        )
      )
    );
};
