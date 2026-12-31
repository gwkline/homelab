import type { TimeBucket } from "@homelab/api/photos";
import { Schema } from "effect";

export const levels = ["years", "months", "days", "cozy", "dense"] as const;
export const ZoomLevel = Schema.Literals(levels);
export type ZoomLevel = typeof ZoomLevel.Type;
export const defaultZoom = "days" satisfies ZoomLevel;

export const rowGap = 4;
export const headingHeight = 30;
const cardHeight = 94;
export const bucketPadding = 12;

const minimumRatio = 0.4;
const maximumRatio = 3;
const ratioOf = ({ ratio }: { readonly ratio: number }) =>
  Number.isFinite(ratio) && ratio > 0
    ? Math.max(minimumRatio, Math.min(ratio, maximumRatio))
    : 4 / 3;

export interface JustifiedRow<T> {
  readonly items: readonly T[];
  readonly widths: readonly number[];
  readonly height: number;
}

export const packJustifiedRows = <T extends { readonly ratio: number }>(
  items: readonly T[],
  containerWidth: number,
  targetRowHeight: number,
  gap: number
): JustifiedRow<T>[] => {
  if (containerWidth <= 0 || targetRowHeight <= 0 || gap < 0) {
    return [];
  }
  const rows: JustifiedRow<T>[] = [];
  let members: T[] = [];
  let ratios: number[] = [];
  let sum = 0;
  const flush = (justify: boolean) => {
    if (members.length === 0) {
      return;
    }
    const fitted = (containerWidth - (members.length - 1) * gap) / sum;
    const height = justify ? fitted : Math.min(targetRowHeight, fitted);
    rows.push({
      height,
      items: members,
      widths: ratios.map((ratio) => ratio * height),
    });
    members = [];
    ratios = [];
    sum = 0;
  };
  for (const item of items) {
    const ratio = ratioOf(item);
    const previousWidth = sum * targetRowHeight + (members.length - 1) * gap;
    const nextWidth = previousWidth + ratio * targetRowHeight + gap;
    if (
      nextWidth >= containerWidth &&
      members.length > 0 &&
      (members.length * gap >= containerWidth ||
        containerWidth - previousWidth < nextWidth - containerWidth)
    ) {
      flush(true);
    }
    members.push(item);
    ratios.push(ratio);
    sum += ratio;
    if (sum * targetRowHeight + (members.length - 1) * gap >= containerWidth) {
      flush(true);
    }
  }
  flush(false);
  return rows;
};

export const groupBucketsByYear = (
  buckets: readonly (typeof TimeBucket.Type)[]
) =>
  [...Map.groupBy(buckets, ({ timeBucket }) => timeBucket.slice(0, 4))].map(
    ([year, months]) => ({
      count: months.reduce((total, month) => total + month.count, 0),
      months,
      year,
    })
  );

export const targetHeight = (width: number, zoom: ZoomLevel) => {
  const narrow = width < 540;
  if (zoom === "cozy") {
    return narrow ? 170 : 242;
  }
  if (zoom === "dense") {
    return Math.max(narrow ? 82 : 110, width / 12);
  }
  return narrow ? 120 : 170;
};

export const estimateBucketHeight = (
  count: number,
  width: number,
  zoom: ZoomLevel
) => {
  if (zoom === "years" || zoom === "months") {
    return cardHeight;
  }
  const height = targetHeight(width, zoom);
  const minimumRows = 1;
  const activeDays = 24;
  const columns = Math.max(
    minimumRows,
    Math.round(width / (height * (4 / 3) + rowGap))
  );
  const days = Math.min(
    activeDays,
    Math.max(minimumRows, Math.ceil(count / 9))
  );
  return (
    headingHeight * (days + 1) +
    Math.ceil(count / columns) * (height + rowGap) +
    bucketPadding
  );
};

const firstEndingAfter = (
  entries: readonly { readonly top: number; readonly height: number }[],
  position: number
) => {
  let first = 0;
  let last = entries.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const entry = entries[middle];
    if (entry && entry.top + entry.height <= position) {
      first = middle + 1;
    } else {
      last = middle;
    }
  }
  return first;
};

export const inWindow = <
  T extends { readonly top: number; readonly height: number },
>(
  entries: readonly T[],
  start: number,
  end: number
) => {
  const visible: T[] = [];
  for (
    let index = firstEndingAfter(entries, start);
    index < entries.length;
    index += 1
  ) {
    const entry = entries[index];
    if (entry === undefined || entry.top >= end) {
      break;
    }
    visible.push(entry);
  }
  return visible;
};
