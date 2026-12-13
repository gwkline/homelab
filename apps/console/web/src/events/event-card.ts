import type { EventsWatch } from "@homelab/api/events";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";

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
  const eventsHref = AppRoute.Events.href({
    search: {
      involved: objectName,
      ...(event.involvedUid === null ? {} : { filter: event.involvedUid }),
      ...(namespace === null ? {} : { objectNamespace: namespace }),
      ...(event.involvedUid === null ? {} : { objectUid: event.involvedUid }),
    },
  });
  return h.article
    .key(event.uid)
    .class("events-card")
    .children(
      h.div
        .class("events-heading")
        .children(
          h.span
            .class(`events-type events-type-${event.type.toLocaleLowerCase()}`)
            .children(event.type),
          h.h2.children(event.reason),
          h.span
            .class("events-count")
            .children(
              event.count === null ? "Count not reported" : `×${event.count}`
            )
        ),
      h.p
        .class("events-object")
        .children(
          "Involved object: ",
          objectHref
            ? h.a.attrs({ href: objectHref }).children(objectName)
            : objectName,
          namespace === null ? " (cluster-scoped)" : ` · ${namespace}`
        ),
      h.p
        .class("events-namespace")
        .children(`Event namespace: ${event.namespace}`),
      h.dl.children(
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
    );
};
