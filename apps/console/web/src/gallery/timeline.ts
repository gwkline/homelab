// The Timeline and EventList gallery entry: the same four events in both
// shapes — a plain chronological list and a vertical timeline — with one
// event whose reason is absent and a named truncation line. The times are
// caller-rendered strings, so the primitive never reads a clock. The
// shell's theme toggle flips both specimens.
import { EventList, Timeline } from "@homelab/design/Timeline";
import type { TimelineEvent } from "@homelab/design/Timeline";
import type { Html } from "effect/ui/html";

// Newest first, exactly as the caller ordered it: the primitive must not
// sort these by time, which is why one time is deliberately out of order.
const events: readonly TimelineEvent[] = [
  {
    kind: "ok",
    reason: "Deployment api-7f9c rolled out three replicas.",
    time: "14:02",
  },
  {
    kind: "info",
    reason: "Factory run 412 collected the pull request checks.",
    time: "13:47",
  },
  {
    kind: "warn",
    time: "13:12",
  },
  {
    kind: "danger",
    reason: "Pod web-01 was evicted after exceeding its memory limit.",
    time: "11:58",
  },
];

export const TimelineGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Timeline and EventList" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Timeline and EventList")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "One caller-ordered sequence of events in two shapes: the kind word, the reason and the formatted time, with truncation named rather than silent."
          ),
        h.p.class("muted").children("EventList — chronological rows"),
        EventList(h, {
          events,
          label: "Recent events",
          more: "+ 12 earlier events",
        }),
        h.p.class("muted").children("Timeline — the same events on a rail"),
        Timeline(h, {
          events,
          label: "Recent events timeline",
          more: "+ 12 earlier events",
        })
      )
    );
