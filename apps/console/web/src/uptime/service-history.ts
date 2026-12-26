import type { UptimeService } from "@homelab/api/uptime";
import { Icon } from "@homelab/design/Icon";
import { StatusDot } from "@homelab/design/Status";
import { DateTime } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { serviceOf } from "../service-catalog.ts";
import { Message } from "./uptime-message.ts";

export const statuses = {
  degraded: { kind: "warn", label: "Degraded" },
  "no-data": { kind: "neutral", label: "No data" },
  operational: { kind: "ok", label: "Operational" },
  outage: { kind: "danger", label: "Outage" },
  "scaled-to-zero": { kind: "neutral", label: "Scaled to zero" },
  unknown: { kind: "unknown", label: "Unknown" },
} as const;

const historyStatuses = [
  "operational",
  "degraded",
  "outage",
  "no-data",
] as const;
export const currentStatuses = [
  "operational",
  "degraded",
  "outage",
  "unknown",
  "scaled-to-zero",
] as const;

const serviceKey = (service: UptimeService) => `${service.kind}/${service.id}`;

const hasAppLink = ({ kind, currentStatus }: UptimeService) =>
  kind !== "DaemonSet" ||
  (currentStatus !== "outage" && currentStatus !== "unknown");

export const dayRef = (service: string, date: string) =>
  Html.ref(`${service}/${date}`, "button");

export const percent = (value: number | null) =>
  value === null ? "No data" : `${value.toFixed(2)}%`;

const shortDate = (date: string) =>
  DateTime.format(DateTime.makeUnsafe(date), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

const moveDay = (days: UptimeService["days"], index: number, key: string) => {
  switch (key) {
    case "ArrowLeft": {
      return days[index - 1] ?? days[index];
    }
    case "ArrowRight": {
      return days[index + 1] ?? days[index];
    }
    case "Home": {
      return days[0];
    }
    case "End": {
      return days.at(-1);
    }
    default: {
      return null;
    }
  }
};

const HistoryDetails = (
  h: Html.H<typeof Message.Type>,
  service: UptimeService,
  key: string,
  displayName: string,
  selection: { readonly date: string; readonly service: string } | null
) => {
  const last = service.days.at(-1);
  const selected =
    (selection?.service === key &&
      service.days.find(({ date }) => date === selection.date)) ||
    last;
  return h.div.class("uptime-details").children(
    h.div.class("uptime-inspection").children(
      h.span.class("muted").children(service.id),
      h.span
        .class("muted")
        .children(
          service.errorBudgetRemainingPercent === null
            ? "No SLO budget data"
            : `${percent(service.errorBudgetRemainingPercent)} SLO budget left`
        ),
      h.div
        .attrs({ "aria-label": "Daily history legend", role: "group" })
        .class("uptime-legend")
        .children(
          historyStatuses.map((state) =>
            StatusDot(h, statuses[state].kind, statuses[state].label)
          )
        )
    ),
    h.div
      .attrs({
        "aria-label": `${service.id} daily history (UTC)`,
        role: "group",
      })
      .class("uptime-history")
      .children(
        service.days.map((day, index) => {
          const isSelected = selected?.date === day.date;
          const label = `${day.date} UTC · ${statuses[day.status].label}`;
          const message = Message.FocusedDay({
            date: day.date,
            service: key,
          });
          // ui-button: The button is a chart segment with roving focus, not a toolbar control.
          return h.button
            .key(day.date)
            .ref(dayRef(key, day.date))
            .attrs({
              "aria-label": label,
              "aria-pressed": isSelected ? "true" : "false",
              "data-day-state": day.status,
              tabindex: isSelected ? "0" : "-1",
              title: label,
              type: "button",
            })
            .class("uptime-day")
            .on("click", message)
            .on("focus", message)
            .on(
              "keydown",
              ({ key: pressed }) => {
                const next = moveDay(service.days, index, pressed);
                if (next?.date === day.date) {
                  return message;
                }
                return next
                  ? Message.MovedDay({ date: next.date, service: key })
                  : undefined;
              },
              { preventDefault: true }
            )
            .children();
        })
      ),
    h.div
      .class("uptime-axis", "muted")
      .children(
        h.span.children(service.days[0] ? shortDate(service.days[0].date) : ""),
        h.span.children(last ? `${shortDate(last.date)} · UTC` : "")
      ),
    h.div.class("uptime-inspection").children(
      selected
        ? h.div
            .attrs({
              "aria-live": selection?.service === key ? "polite" : "off",
            })
            .children(
              h.strong.children(shortDate(selected.date)),
              ` · ${statuses[selected.status].label} · `,
              selected.sampleCount === 0
                ? "No active samples"
                : `${percent(selected.uptimePercent)} uptime · ${selected.downtimeMinutes} min est. downtime · ${selected.sampleCount} hourly samples`
            )
        : null,
      hasAppLink(service)
        ? h.a
            .attrs({
              "aria-label": `View ${displayName} in Apps`,
              href: AppRoute.Workloads.href({
                params: {
                  "*": `${service.namespace}/${service.kind}/${service.name}`,
                },
              }),
            })
            .children("View app")
        : null
    )
  );
};

export const ServiceHistory = (
  h: Html.H<typeof Message.Type>,
  service: UptimeService,
  expandedService: string | null,
  selection: { readonly date: string; readonly service: string } | null
) => {
  const key = serviceKey(service);
  const expanded = expandedService === key;
  const { displayName } = serviceOf(service);
  const label = service.name.startsWith("ts-")
    ? `${displayName} · ${service.id}`
    : displayName;
  const status = statuses[service.currentStatus];
  return h.li
    .key(key)
    .class("uptime-service")
    .children(
      h.div.class("uptime-row").children(
        h.h3.class("uptime-name").children(label),
        h.div
          .class("uptime-status")
          .children(StatusDot(h, status.kind, status.label)),
        h.div
          .attrs({ "aria-hidden": "true" })
          .class("uptime-preview")
          .children(
            service.days.map((day) =>
              h.span.key(day.date).attr("data-day-state", day.status).children()
            )
          ),
        h.span.class("uptime-value").children(percent(service.uptimePercent)),
        h.button
          .attrs({
            "aria-expanded": expanded ? "true" : "false",
            "aria-label": `${label} details`,
            type: "button",
          })
          .class("button", "button-ghost", "button-sm", "uptime-expand")
          .on("click", Message.ToggledService({ service: key }))
          .children(
            Icon(h, { name: expanded ? "chevronDown" : "chevronRight" })
          )
      ),
      expanded ? HistoryDetails(h, service, key, label, selection) : null
    );
};
