import type { EventsWatch } from "@homelab/api/events";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";

// slop: One compact event card keeps object navigation, exact time and details together.
export const eventCard = <M>(
  h: Html.H<M>,
  event: EventsWatch["events"][number]
) => {
  const namespace = event.involvedNamespace;
  let objectHref: string | undefined;
  if (event.involvedKind.toLocaleLowerCase() === "pod" && namespace !== null) {
    objectHref = AppRoute.Pod.href({
      params: { name: event.involvedName, namespace },
    });
  } else if (
    event.involvedKind.toLocaleLowerCase() === "node" &&
    namespace === null
  ) {
    objectHref = AppRoute.Machine.href({
      params: { name: event.involvedName },
    });
  }
  const objectName = `${event.involvedKind}/${event.involvedName}`;
  const observedAt = event.lastObservedAt ?? event.firstObservedAt;
  const observedDate = observedAt === null ? null : new Date(observedAt);
  const localTime =
    observedDate === null || Number.isNaN(observedDate.getTime())
      ? "Time unavailable"
      : observedDate.toLocaleString();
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
        h.strong.children(event.reason),
        objectHref
          ? h.a.attrs({ href: objectHref }).children(objectName)
          : h.span.children(objectName),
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
            event.count === null ? "Count unavailable" : `×${event.count}`
          )
      ),
      h.details.class("events-details").children(
        h.summary.children("Details"),
        h.dl.children(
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
          .children("Show Events for this object"),
        namespace !== null && event.involvedKind.toLocaleLowerCase() === "pod"
          ? h.a
              .class("events-related")
              .attrs({
                href: AppRoute.Issues.href({
                  search: { filter: event.involvedName, namespace },
                }),
              })
              .children("Show Pod issues")
          : null
      )
    );
};
