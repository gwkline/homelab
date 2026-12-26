import type { TimelineEvent } from "@homelab/api/events";
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import { Inspector } from "@homelab/design/PageLayout";
import { StatusBadge } from "@homelab/design/Status";

import { AppRoute } from "../registry/routes.ts";
import { subjectLabel } from "./activity-scope.ts";
import {
  eventButtonId,
  observedLocalTime,
  subjectContext,
  subjectHref,
} from "./event-card.ts";
import { EventsPageDef } from "./events-page-def.ts";
import { reasonLabel } from "./reason-label.ts";

const sameSubject = (a: TimelineEvent, b: TimelineEvent) => {
  if (a.involvedUid !== null && b.involvedUid !== null) {
    return a.involvedUid === b.involvedUid;
  }
  return (
    a.involvedKind === b.involvedKind &&
    a.involvedName === b.involvedName &&
    a.involvedNamespace === b.involvedNamespace
  );
};

const openLabel = (event: TimelineEvent) => {
  const kind = subjectLabel(event.involvedKind);
  return kind ? `Open ${kind.toLocaleLowerCase()}` : "Open resource";
};

export const EventInspector = EventsPageDef.fragment(
  (h, event: TimelineEvent, allEvents: readonly TimelineEvent[]) => {
    const namespace = event.involvedNamespace;
    const objectHref = subjectHref(event);
    const objectName = `${event.involvedKind}/${event.involvedName}`;
    const isWarning = event.type === "Warning";
    const label = reasonLabel(event.reason);
    const eventsHref = AppRoute.Events.href({
      search: {
        involved: objectName,
        ...(namespace === null ? {} : { objectNamespace: namespace }),
        ...(event.involvedUid === null ? {} : { objectUid: event.involvedUid }),
      },
    });
    const siblings = allEvents.filter(
      (other) => other.uid !== event.uid && sameSubject(event, other)
    );
    const reportSummary =
      event.count === null
        ? "Report count not provided"
        : `${event.count} report${event.count === 1 ? "" : "s"} observed`;

    return Inspector(h, {
      body: h.div.class("event-inspector-body").children(
        h.div
          .class("event-inspector-meta")
          .children(
            StatusBadge(h, isWarning ? "warn" : "neutral", event.type),
            h.span.class("event-inspector-reports").children(reportSummary)
          ),
        h.p
          .class("event-inspector-summary")
          .children(`${subjectContext(event)} · ${event.involvedName}`),
        h.div.class("event-inspector-actions").children(
          objectHref
            ? h.a
                .class("button", "button-primary", "button-sm")
                .attrs({ href: objectHref })
                .children(openLabel(event))
            : null,
          h.a
            .class("button", "button-secondary", "button-sm")
            .attrs({ href: eventsHref })
            .children("Related activity"),
          namespace !== null && event.involvedKind.toLocaleLowerCase() === "pod"
            ? h.a
                .class("button", "button-secondary", "button-sm")
                .attrs({
                  href: AppRoute.Issues.href({
                    search: { filter: event.involvedName, namespace },
                  }),
                })
                .children("Current instance issues")
            : null,
          h.a
            .class("button", "button-ghost", "button-sm")
            .attrs({ href: AppRoute.Logs.href() })
            .children("Live logs")
        ),
        h.div.class("event-inspector-section").children(
          KeyValueGrid(h, {
            columns: 1,
            facts: [
              {
                copyLabel: "object name",
                copyable: true,
                term: "Object",
                value: `${objectName}${namespace === null ? " (cluster-scoped)" : ` · ${namespace}`}`,
              },
              {
                copyLabel: "reason",
                copyable: true,
                term: "Reason",
                value: event.reason,
              },
              {
                term: "Event namespace",
                value: event.namespace,
              },
              {
                term: "Reports",
                value:
                  event.count === null ? "Not reported" : String(event.count),
              },
              {
                term: "First observed",
                value: observedLocalTime(event.firstObservedAt),
              },
              {
                term: "Last observed",
                value: observedLocalTime(event.lastObservedAt),
              },
            ],
            label: "Event facts",
          })
        ),
        siblings.length > 0
          ? h.div.class("event-inspector-siblings").children(
              h.h3
                .class("event-inspector-heading")
                .children(
                  `Other activity for ${event.involvedName} (${siblings.length})`
                ),
              h.ul.class("event-sibling-list").children(
                ...siblings.map((sibling) => {
                  const siblingWarning = sibling.type === "Warning";
                  const siblingAt =
                    sibling.lastObservedAt ?? sibling.firstObservedAt;
                  return h.li.key(sibling.uid).children(
                    h.button
                      .class("event-sibling-btn")
                      .attrs({
                        "aria-pressed": "false",
                        type: "button",
                      })
                      .on("click", {
                        _tag: "Inspect",
                        selected: sibling.uid,
                      })
                      .children(
                        StatusBadge(
                          h,
                          siblingWarning ? "warn" : "neutral",
                          sibling.type
                        ),
                        h.span
                          .class("event-sibling-reason")
                          .children(reasonLabel(sibling.reason)),
                        h.span
                          .class("event-sibling-meta")
                          .children(
                            `${sibling.count === null ? "—" : `${sibling.count}×`} · ${observedLocalTime(siblingAt)}`
                          )
                      )
                  );
                })
              )
            )
          : null,
        h.details.class("event-diagnostics").children(
          h.summary.children("Technical details"),
          KeyValueGrid(h, {
            columns: 1,
            facts: [
              {
                copyLabel: "event UID",
                copyable: true,
                term: "Event UID",
                value: event.uid,
              },
              {
                copyLabel: "object UID",
                copyable: event.involvedUid !== null,
                term: "Object UID",
                value: event.involvedUid ?? undefined,
              },
              {
                term: "First observed (ISO)",
                value: event.firstObservedAt ?? undefined,
              },
              {
                term: "Last observed (ISO)",
                value: event.lastObservedAt ?? undefined,
              },
            ],
            label: "Technical details",
          })
        )
      ),
      onClose: () => ({ _tag: "Inspect" as const, selected: undefined }),
      returnTo: eventButtonId(event.uid),
      title: label,
    }).key(event.uid);
  }
);
