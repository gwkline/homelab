import type { TimelineEvent } from "@homelab/api/events";

const observedTime = (event: TimelineEvent) => {
  const timestamp = new Date(
    event.lastObservedAt ?? event.firstObservedAt ?? ""
  ).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

// Align to whole minutes so a new observation doesn't slide every boundary.
// The selection stores both ends so a live refresh can't redefine the interval.
export const activityWindow = (events: readonly TimelineEvent[]) => {
  const times = events.map(observedTime).filter((time) => time !== null);
  const unknown = events.length - times.length;
  if (times.length === 0) {
    return { buckets: [], unknown };
  }
  const minute = 60_000;
  const first = Math.floor(Math.min(...times) / minute);
  const last = Math.floor(Math.max(...times) / minute);
  const step = Math.ceil((last - first + 1) / 12) * minute;
  const start = first * minute;
  const buckets = Array.from(
    { length: Math.floor(((last - first) * minute) / step) + 1 },
    (_, index) => ({
      count: 0,
      end: start + (index + 1) * step,
      start: start + index * step,
      warnings: 0,
    })
  );
  for (const event of events) {
    const observed = observedTime(event);
    if (observed === null) {
      continue;
    }
    const bucket = buckets[Math.floor((observed - start) / step)];
    if (bucket) {
      bucket.count += 1;
      if (event.type === "Warning") {
        bucket.warnings += 1;
      }
    }
  }
  return { buckets, unknown };
};

export const intervalOf = (value?: string) => {
  if (value === undefined) {
    return null;
  }
  const [start, end] = value.split("_").map(Number);
  if (
    start === undefined ||
    end === undefined ||
    !(start < end) ||
    !Number.isFinite(new Date(start).getTime()) ||
    !Number.isFinite(new Date(end).getTime())
  ) {
    return null;
  }
  return { end, start };
};

export const rangeText = (start: number, end: number) => {
  const format = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
  });
  return format.formatRange(start, end);
};

export const withinInterval = (
  events: readonly TimelineEvent[],
  value?: string
) => {
  const range = intervalOf(value);
  if (!range) {
    return events;
  }
  return events.filter((event) => {
    const at = observedTime(event);
    return at !== null && at >= range.start && at < range.end;
  });
};
