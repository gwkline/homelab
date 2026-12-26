import type { EventsWatch, TimelineEvent } from "@homelab/api/events";
import { Icon } from "@homelab/design/Icon";
import { StatusBadge } from "@homelab/design/Status";

import { AppRoute } from "../registry/routes.ts";
import { subjectLabel } from "./activity-scope.ts";
import { EventsPageDef } from "./events-page-def.ts";
import { reasonLabel } from "./reason-label.ts";

export const subjectContext = (event: TimelineEvent) => {
  const subject = subjectLabel(event.involvedKind) ?? event.involvedKind;
  return event.involvedNamespace
    ? `${subject} · ${event.involvedNamespace}`
    : subject;
};

export const observedLocalTime = (value: string | null) => {
  if (value === null) {
    return "Time unavailable";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : date.toLocaleString(undefined, {
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        month: "short",
      });
};

export const matchesActivity = (
  event: EventsWatch["events"][number],
  filter: string
) => {
  const {
    reason,
    namespace,
    involvedKind: kind,
    involvedName: name,
    involvedNamespace,
  } = event;
  return [
    `${reason} ${namespace} ${kind} ${name} ${involvedNamespace ?? ""}`,
    `${kind}/${name}`,
    reasonLabel(reason),
    `${subjectLabel(kind) ?? kind} ${name}`,
    subjectContext(event),
    event.type,
  ].some((text) =>
    text.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
  );
};

export const subjectHref = (event: TimelineEvent) => {
  const {
    involvedKind: kind,
    involvedNamespace: namespace,
    involvedName: name,
    involvedUid: uid,
  } = event;
  if (kind.toLowerCase() === "pod" && namespace !== null) {
    return AppRoute.Pod.href({ params: { name, namespace } });
  }
  if (kind.toLowerCase() === "node" && namespace === null) {
    return AppRoute.Machine.href({ params: { name } });
  }
  if ((kind === "Job" || kind === "CronJob") && namespace !== null) {
    return AppRoute.Job.href({
      params: { kind, name, namespace },
      search: uid ? { uid } : { eventUid: event.uid },
    });
  }
};

export const eventButtonId = (uid: string) => `event-${uid}`;

export const EventCard = EventsPageDef.fragment(
  (h, event: TimelineEvent, selected: boolean) => {
    const objectHref = subjectHref(event);
    const observedAt = event.lastObservedAt ?? event.firstObservedAt;
    const localTime = observedLocalTime(observedAt);
    const isWarning = event.type === "Warning";
    const repeated = isWarning && event.count !== null && event.count > 1;
    const label = reasonLabel(event.reason);
    return h.article
      .key(event.uid)
      .attrs({
        "data-selected": selected ? "true" : "false",
        "data-severity": event.type.toLocaleLowerCase(),
      })
      .class("events-card")
      .children(
        h.div.class("events-row").children(
          StatusBadge(h, isWarning ? "warn" : "neutral", event.type),
          h.strong.class("event-reason").children(label),
          h.div
            .class("event-subject")
            .children(
              objectHref
                ? h.a.attrs({ href: objectHref }).children(event.involvedName)
                : h.span.children(event.involvedName),
              h.span.class("event-context").children(subjectContext(event))
            ),
          h.time
            .attrs(
              observedAt === null
                ? { "aria-label": "Event time unavailable" }
                : {
                    "aria-label": `Exact timestamp ${observedAt}`,
                    datetime: observedAt,
                    title: observedAt,
                  }
            )
            .children(localTime),
          h.span
            .class(
              repeated ? "events-count events-count-repeated" : "events-count"
            )
            .children(
              event.count === null
                ? "—"
                : `${event.count} report${event.count === 1 ? "" : "s"}`
            )
        ),
        h.button
          .class("event-inspect-btn")
          .attrs({
            "aria-label": `Details for ${label} on ${event.involvedName}`,
            "aria-pressed": selected ? "true" : "false",
            id: eventButtonId(event.uid),
            type: "button",
          })
          .on("click", {
            _tag: "Inspect",
            selected: selected ? undefined : event.uid,
          })
          .children(
            h.span.children("Details"),
            Icon(h, { name: "chevronRight" })
          )
      );
  }
);
