import type { TimelineEvent } from "@homelab/api/events";
import { it, expect } from "vitest";

import {
  activityWindow,
  withinInterval,
} from "../web/src/events/activity-window.ts";

const event = (time: string | null, uid = "a"): TimelineEvent => ({
  uid,
  type: "Warning",
  reason: "BackOff",
  namespace: "home",
  count: 35,
  firstObservedAt: null,
  lastObservedAt: time,
  involvedKind: "Pod",
  involvedName: "web",
  involvedNamespace: "home",
  involvedUid: null,
});
it("counts retained objects once even during a burst of repeated warnings", () => {
  const events = Array.from({ length: 1000 }, (_, index) =>
    event("2026-12-09T03:05:01Z", String(index))
  );
  expect(activityWindow(events).buckets).toMatchObject([
    { count: 1000, warnings: 1000 },
  ]);
});
it("keeps unknown times separate and uses the first observation if needed", () => {
  const unknown = [event(null), event("bad")];
  expect(activityWindow(unknown)).toEqual({ buckets: [], unknown: 2 });
  const first = {
    ...event(null),
    firstObservedAt: "2026-12-09T03:05:01Z",
    type: "Normal",
  };
  const later = event("2026-12-09T03:06:00Z", "b");
  const rows = [...unknown, first, later];
  const { buckets } = activityWindow(rows);
  expect(buckets).toMatchObject([
    { count: 1, warnings: 0 },
    { count: 1, warnings: 1 },
  ]);
  expect(
    withinInterval(rows, `${buckets[0]?.start}_${buckets[0]?.end}`)
  ).toEqual([first]);
  expect(withinInterval(rows, "invalid")).toEqual(rows);
  expect(activityWindow([]).buckets).toEqual([]);
});
