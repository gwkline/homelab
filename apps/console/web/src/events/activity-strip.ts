import type { TimelineEvent } from "@homelab/api/events";

import type { AppRoute } from "../registry/routes.ts";
import type { SubjectSummary } from "./activity-scope.ts";
import { subjectLabel, summarizeSubjects } from "./activity-scope.ts";
import { activityWindow, intervalOf, rangeText } from "./activity-window.ts";
import { EventsPageDef } from "./events-page-def.ts";

type EventsSearch = Extract<AppRoute, { _tag: "Events" }>["search"];

interface ActivityStripProps {
  readonly allMatching: readonly TimelineEvent[];
  readonly displayedCount: number;
  readonly scopeForSeverity: readonly TimelineEvent[];
  readonly scopeForSubjects: readonly TimelineEvent[];
  readonly search: EventsSearch;
  readonly statusPrefix: string;
  readonly totalCount: number;
}

const quantity = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const SeveritySegments = EventsPageDef.fragment(
  (h, events: readonly TimelineEvent[], activeType: EventsSearch["type"]) => {
    const warnings = events.filter((event) => event.type === "Warning").length;
    const normal = events.length - warnings;
    const segments: readonly {
      readonly count: number;
      readonly label: string;
      readonly type: EventsSearch["type"];
      readonly warn?: boolean;
    }[] = [
      { count: events.length, label: "All", type: undefined },
      { count: warnings, label: "Warnings", type: "Warning", warn: true },
      { count: normal, label: "Normal", type: "Normal" },
    ];
    return h.div
      .class("activity-segments")
      .attrs({ "aria-label": "Filter by severity", role: "group" })
      .children(
        ...segments.map((segment) => {
          const pressed = activeType === segment.type;
          const nextType =
            segment.type === undefined || pressed ? undefined : segment.type;
          return h.button
            .key(segment.label)
            .class("activity-segment")
            .attrs({
              "aria-pressed": pressed ? "true" : "false",
              type: "button",
            })
            .on("click", { _tag: "SearchChanged", type: nextType })
            .children(
              h.span.children(segment.label),
              h.span
                .class(
                  segment.warn
                    ? "activity-segment-count activity-segment-warn"
                    : "activity-segment-count"
                )
                .children(String(segment.count))
            );
        })
      );
  }
);

const ActivityHistogram = EventsPageDef.fragment(
  (
    h,
    buckets: ReturnType<typeof activityWindow>["buckets"],
    selected: string | undefined
  ) => {
    const first = buckets.at(0);
    const last = buckets.at(-1);
    if (!first || !last) {
      return null;
    }
    const single = buckets.length === 1;
    const peak = Math.max(0, ...buckets.map((bucket) => bucket.count));
    return h.div.class("activity-chart").children(
      h.div
        .class("activity-bars")
        .attrs({ "data-single": String(single) })
        .children(
          ...buckets.map(({ start, end, count, warnings: total }) => {
            const key = `${start}_${end}`;
            const time = rangeText(start, end);
            const label = `${time} · ${quantity(count, "event")} · ${quantity(total, "warning")}`;
            const normalHeight = peak > 0 ? ((count - total) / peak) * 68 : 0;
            const warnHeight = peak > 0 ? (total / peak) * 68 : 0;
            return h.button
              .key(key)
              .attrs({
                "aria-label": label,
                "aria-pressed": selected === key ? "true" : "false",
                disabled: count === 0 ? "" : undefined,
                title: label,
                type: "button",
              })
              .on("click", {
                _tag: "SearchChanged",
                interval: selected === key ? undefined : key,
              })
              .children(
                ...(single
                  ? [
                      h.span.children(time),
                      h.span
                        .class(total ? "activity-warning" : "activity-normal")
                        .attrs({ "aria-hidden": "true" }),
                    ]
                  : [
                      count
                        ? h.span
                            .class("activity-bar-count")
                            .children(String(count))
                        : null,
                      h.span
                        .class("activity-normal")
                        .style({ height: `${normalHeight}%` }),
                      h.span
                        .class("activity-warning")
                        .style({ height: `${warnHeight}%` }),
                    ])
              );
          })
        ),
      single
        ? null
        : h.div.class("activity-axis").children(
            ...[first.start, last.end].map((time) =>
              h.span.children(
                new Date(time).toLocaleString(undefined, {
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  month: "short",
                })
              )
            )
          )
    );
  }
);

const subjectQualifier = (
  subject: SubjectSummary,
  subjects: readonly SubjectSummary[]
) => {
  const sameName = subjects.filter((other) => other.name === subject.name);
  if (sameName.length <= 1) {
    return null;
  }
  const sameInvolved = sameName.filter(
    (other) => other.involved === subject.involved
  );
  const parts: string[] = [];
  if (sameName.length > sameInvolved.length) {
    parts.push(subjectLabel(subject.kind) ?? subject.kind);
  }
  if (sameInvolved.length > 1 && subject.namespace !== null) {
    parts.push(subject.namespace);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
};

const HotSubjects = EventsPageDef.fragment(
  (h, subjects: readonly SubjectSummary[], search: EventsSearch) => {
    if (subjects.length <= 1) {
      return null;
    }
    return h.div
      .class("activity-objects")
      .attrs({ "aria-label": "Filter by object", role: "group" })
      .children(
        ...subjects.map((subject) => {
          const isActive =
            search.involved === subject.involved &&
            (subject.namespace === null ||
              search.objectNamespace === subject.namespace);
          const qualifier = subjectQualifier(subject, subjects);
          return h.button
            .key(`${subject.involved}:${subject.namespace ?? ""}`)
            .class("activity-object-chip")
            .attrs({
              "aria-pressed": isActive ? "true" : "false",
              type: "button",
            })
            .on("click", {
              _tag: "SearchChanged",
              involved: isActive ? undefined : subject.involved,
              objectNamespace: isActive
                ? undefined
                : (subject.namespace ?? undefined),
              objectUid: undefined,
            })
            .children(
              qualifier
                ? h.span.class("activity-object-kind").children(qualifier)
                : null,
              h.span.class("activity-object-name").children(subject.name),
              h.span
                .class(
                  subject.warnings > 0
                    ? "activity-object-count activity-object-warn"
                    : "activity-object-count"
                )
                .children(String(subject.count))
            );
        })
      );
  }
);

export const ActivityStrip = EventsPageDef.fragment(
  (h, props: ActivityStripProps) => {
    const {
      allMatching,
      displayedCount,
      scopeForSeverity,
      scopeForSubjects,
      search,
      statusPrefix,
      totalCount,
    } = props;
    const { buckets, unknown } = activityWindow(allMatching);
    const active = intervalOf(search.interval);
    const hotSubjects = summarizeSubjects(scopeForSubjects);

    return h.section
      .class("activity-window")
      .attrs({ "aria-label": "Activity by observation time" })
      .children(
        h.div.class("activity-header").children(
          SeveritySegments(h, scopeForSeverity, search.type),
          h.div.class("activity-header-meta").children(
            active
              ? h.button
                  .class(
                    "button",
                    "button-secondary",
                    "button-sm",
                    "activity-reset"
                  )
                  .attrs({ type: "button" })
                  .on("click", { _tag: "SearchChanged", interval: undefined })
                  .children(
                    `Clear time filter · ${rangeText(active.start, active.end)}`
                  )
              : null,
            h.p
              .attrs({ "aria-live": "polite", role: "status" })
              .class("events-freshness")
              .children(
                displayedCount === totalCount
                  ? `${statusPrefix}${quantity(totalCount, "event")}`
                  : `${statusPrefix}${displayedCount} of ${totalCount} events`
              )
          )
        ),
        ActivityHistogram(h, buckets, search.interval),
        HotSubjects(h, hotSubjects, search),
        unknown
          ? h.p
              .class("activity-unknown")
              .children(
                `${unknown} with unknown time · excluded from the chart`
              )
          : null
      );
  }
);
