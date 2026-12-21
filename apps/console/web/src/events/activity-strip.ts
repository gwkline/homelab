import type { TimelineEvent } from "@homelab/api/events";

import { activityWindow, intervalOf, rangeText } from "./activity-window.ts";
import { EventsPageDef } from "./events-page-def.ts";

const quantity = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export const ActivityStrip = EventsPageDef.fragment(
  (h, events: readonly TimelineEvent[], selected?: string) => {
    const { buckets, unknown } = activityWindow(events);
    const first = buckets.at(0);
    const last = buckets.at(-1);
    const single = buckets.length === 1;
    const active = intervalOf(selected);
    let peak = 0;
    let warnings = 0;
    for (const bucket of buckets) {
      peak = Math.max(peak, bucket.count);
      warnings += bucket.warnings;
    }
    return h.section
      .class("activity-window")
      .attrs({ "aria-label": "Activity by observation time" })
      .children(
        first && last
          ? h.div.children(
              h.div.class("activity-caption").children(
                h.strong.children("Retained events"),

                h.span
                  .class("activity-warnings")
                  .children(quantity(warnings, "warning"))
              ),
              h.div
                .class("activity-bars")
                .attrs({ "data-single": String(single) })
                .children(
                  ...buckets.map(({ start, end, count, warnings: total }) => {
                    const key = `${start}_${end}`;
                    const time = rangeText(start, end);
                    const label = `${time} · ${quantity(count, "event")} · ${quantity(total, "warning")}`;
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
                                .class(
                                  total ? "activity-warning" : "activity-normal"
                                )
                                .attrs({ "aria-hidden": "true" }),
                            ]
                          : [
                              count ? h.span.children(String(count)) : null,
                              h.span.class("activity-normal").style({
                                height: `${((count - total) / peak) * 65}%`,
                              }),
                              h.span
                                .class("activity-warning")
                                .style({ height: `${(total / peak) * 65}%` }),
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
                  ),
              h.span.children(
                single
                  ? "× shows reported occurrences."
                  : "Each event appears once at its latest observation. × shows reported occurrences."
              )
            )
          : null,
        unknown
          ? h.p.children(
              `${unknown} with unknown time · excluded from the chart`
            )
          : null,
        active
          ? h.button
              .class("button", "button-ghost", "button-sm", "activity-reset")
              .attrs({ type: "button" })
              .on("click", { _tag: "SearchChanged", interval: undefined })
              .children(
                `Clear time filter · ${rangeText(active.start, active.end)}`
              )
          : null
      );
  }
);
