// The Timeline and EventList primitives: one caller-ordered sequence of
// events, drawn either as a plain chronological list or as a vertical
// timeline with a rail and a marker per event. Chronology is the caller's
// fact, so neither shape sorts — the events render in exactly the order
// they arrive. Each event carries a kind from the shared status vocabulary
// (whose word is always spelled), a reason in the caller's words, and a
// time the caller already formatted through SP-27; the primitive never
// reads a clock. Truncation is the caller's own line, so a cut list says
// what it left out instead of losing it silently.
import type { Html } from "effect/ui/html";

import { StatusBadge } from "../statusbadge/index.ts";
import type { StatusKind } from "../statusbadge/index.ts";

export interface TimelineEvent {
  // One kind from the shared console vocabulary; the badge spells it, so
  // colour only ever reinforces a word the reader can see.
  readonly kind: StatusKind;
  readonly label?: string;
  readonly datetime?: string;
  // The caller's sentence for what happened. Absent (or blank) leaves the
  // kind word to speak alone rather than opening an empty line.
  readonly reason?: string | undefined;
  // Already formatted by the caller (formatClock, formatAge, …). The
  // primitive owns no clock, so an old event keeps the time it was given.
  readonly time: string;
}

export interface EventListOptions {
  readonly events: readonly TimelineEvent[];
  // Names the list for assistive technology; absent when a surrounding
  // heading already names it.
  readonly label?: string | undefined;
  // The caller's line for events the list omits, such as
  // "+ 12 earlier events", so truncation is stated rather than silent.
  readonly more?: string | undefined;
}

const hasText = (text: string | undefined): text is string =>
  text !== undefined && text !== "";

const reasonOf = <M>(h: Html.H<M>, event: TimelineEvent) =>
  hasText(event.reason)
    ? h.span.class("event-reason").children(event.reason)
    : null;

const timeOf = <M>(h: Html.H<M>, event: TimelineEvent) =>
  h.time
    .attrs({ datetime: event.datetime, title: event.datetime })
    .class("event-time", "data")
    .children(event.time);

const moreLine = <M>(h: Html.H<M>, text: string | undefined) =>
  hasText(text) ? h.li.class("event-more").children(text) : null;

export const EventList = <M>(h: Html.H<M>, options: EventListOptions) => {
  const list = h.ol.class("event-list");
  const named =
    options.label === undefined ? list : list.attr("aria-label", options.label);
  return named.children(
    options.events.map((event, index) =>
      h.li
        .key(String(index))
        .attrs({ "data-status": event.kind })
        .class("event", "event-list-item")
        .children(
          StatusBadge(h, event.kind, event.label),
          reasonOf(h, event),
          timeOf(h, event)
        )
    ),
    moreLine(h, options.more)
  );
};

export const Timeline = <M>(h: Html.H<M>, options: EventListOptions) => {
  const list = h.ol.class("timeline");
  const named =
    options.label === undefined ? list : list.attr("aria-label", options.label);
  return named.children(
    options.events.map((event, index) =>
      h.li
        .key(String(index))
        .attrs({ "data-status": event.kind })
        .class("event", "timeline-event")
        .children(
          h.span.attrs({ "aria-hidden": "true" }).class("timeline-marker"),
          h.div
            .class("timeline-body")
            .children(
              h.div
                .class("timeline-head")
                .children(
                  StatusBadge(h, event.kind, event.label),
                  reasonOf(h, event)
                ),
              timeOf(h, event)
            )
        )
    ),
    moreLine(h, options.more)
  );
};
