import type { EventsWatch } from "@homelab/api/events";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { subjectLabel } from "./activity-scope.ts";

const labels = new Map([
  ["BackOff", "Retry delayed"],
  ["NodeNotReady", "Machine isn’t ready"],
  ["ImagePullBackOff", "Image download delayed"],
  ["BackoffLimitExceeded", "Retry limit reached"],
  ["SawActiveJob", "Run in progress"],
]);
const reasonLabel = (reason: string) => labels.get(reason) ?? reason;

const subjectContext = (event: EventsWatch["events"][number]) => {
  const subject = subjectLabel(event.involvedKind) ?? event.involvedKind;
  return event.involvedNamespace
    ? `${subject} · ${event.involvedNamespace}`
    : subject;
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

const subjectHref = (event: EventsWatch["events"][number]) => {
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

// slop: One compact event card keeps object navigation, exact time and details together.
export const eventCard = <M>(
  h: Html.H<M>,
  event: EventsWatch["events"][number]
) => {
  const namespace = event.involvedNamespace;
  const objectHref = subjectHref(event);
  const objectName = `${event.involvedKind}/${event.involvedName}`;
  const observedAt = event.lastObservedAt ?? event.firstObservedAt;
  const observedDate = observedAt === null ? null : new Date(observedAt);
  const localTime =
    observedDate === null || Number.isNaN(observedDate.getTime())
      ? "Time unavailable"
      : observedDate.toLocaleString(undefined, {
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          month: "short",
        });
  const eventsHref = AppRoute.Events.href({
    search: {
      involved: objectName,
      ...(namespace === null ? {} : { objectNamespace: namespace }),
      ...(event.involvedUid === null ? {} : { objectUid: event.involvedUid }),
    },
  });
  return h.article
    .key(event.uid)
    .class("events-card")
    .children(
      h.div.class("events-row").children(
        h.span
          .class(`events-type events-type-${event.type.toLocaleLowerCase()}`)
          .children(event.type),
        h.strong.children(reasonLabel(event.reason)),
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
          .class("events-count")
          .children(
            event.count === null
              ? "—"
              : `${event.count} report${event.count === 1 ? "" : "s"}`
          )
      ),
      h.details.class("events-details").children(
        h.summary.children("Details"),
        h.dl.children(
          h.dt.children("Reason"),
          h.dd.children(event.reason),
          h.dt.children("Event namespace"),
          h.dd.children(event.namespace),
          h.dt.children("Object"),
          h.dd.children(
            `${objectName}${namespace === null ? " (cluster-scoped)" : ` · ${namespace}`}`
          ),
          h.dt.children("Count"),
          h.dd.children(
            event.count === null ? "Not reported" : String(event.count)
          ),
          h.dt.children("First observed"),
          h.dd.children(event.firstObservedAt ?? "Unavailable"),
          h.dt.children("Last observed"),
          h.dd.children(event.lastObservedAt ?? "Unavailable")
        ),
        h.a
          .class("events-related")
          .attrs({ href: eventsHref })
          .children("Related activity"),
        namespace !== null && event.involvedKind.toLocaleLowerCase() === "pod"
          ? h.a
              .class("events-related")
              .attrs({
                href: AppRoute.Issues.href({
                  search: { filter: event.involvedName, namespace },
                }),
              })
              .children("Current instance issues")
          : null
      )
    );
};
