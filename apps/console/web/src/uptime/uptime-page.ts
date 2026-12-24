import { UptimeRpcs } from "@homelab/api/uptime";
import type { UptimeSnapshot } from "@homelab/api/uptime";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { PageLayout } from "@homelab/design/PageLayout";
import { Panel } from "@homelab/design/Panel";
import { SkeletonRows } from "@homelab/design/Skeleton";
import { SummaryStrip } from "@homelab/design/StatTile";
import { StatusBadge, StatusDot } from "@homelab/design/Status";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiRpc } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  currentStatuses,
  dayRef,
  historyStatuses,
  percent,
  ServiceHistory,
  statuses,
} from "./service-history.ts";
import { UptimeClient, UptimeClientLive } from "./uptime-client.ts";
import { Message } from "./uptime-message.ts";

import "./uptime.css";

class GetUptimeStatus extends UiRpc.QueryService<GetUptimeStatus>()(
  "uptime/GetUptimeStatus",
  {
    client: UptimeClient,
    group: UptimeRpcs,
    refetchInterval: "5 minutes",
    staleTime: "5 minutes",
    tag: "GetUptimeStatus",
  }
) {}

const Selection = Schema.Struct({
  date: Schema.String,
  service: Schema.String,
});

const UptimePage = Html.component({
  message: Message,
  model: Schema.Struct({ selection: Schema.NullOr(Selection) }),
  name: "UptimePage",
  props: Schema.Struct({ route: AppRoute.cases.Uptime }),
  queries: {
    uptime: {
      args: ({ props }) => ({
        days: props.route.search.days === "7" ? (7 as const) : (30 as const),
      }),
      query: GetUptimeStatus,
    },
  },
});

const StatusSummary = UptimePage.fragment((h, snapshot: UptimeSnapshot) => {
  const { overallStatus, overallUptimePercent, services, sloTargetPercent } =
    snapshot;
  const measured = services.filter(
    ({ uptimePercent }) => uptimePercent !== null
  );
  const meeting = measured.filter(
    ({ uptimePercent, sloTargetPercent: target }) =>
      uptimePercent !== null && uptimePercent >= target
  );
  return Panel(h, {
    children: SummaryStrip(h, {
      tiles: [
        { label: "Observed uptime", value: percent(overallUptimePercent) },
        { label: "SLO target", value: `${sloTargetPercent}%` },
        {
          label: "Meeting target",
          value:
            measured.length === 0
              ? "No data"
              : `${meeting.length} of ${measured.length}`,
        },
      ],
    }),
    status: StatusBadge(
      h,
      statuses[overallStatus].kind,
      statuses[overallStatus].label
    ),
    title: "Service status",
  });
});

const Filters = UptimePage.fragment((h) => {
  const { q = "", status = "" } = h.props.route.search;
  const current = currentStatuses.find((value) => value === status);
  return CollectionToolbar<typeof Message.Type>(h, {
    active: current
      ? [{ id: "status", label: "Status", value: statuses[current].label }]
      : [],
    filters: h.label.class("uptime-filter").children(
      h.span.children("Current status"),
      h.select
        .attrs({ "aria-label": "Current status", "data-filter": "status" })
        .value(current ?? "")
        .on("change", ({ value }) => Message.SelectedStatus({ status: value }))
        .children(
          h.option.attrs({ value: "" }).children("All statuses"),
          currentStatuses.map((value) =>
            h.option.key(value).attrs({ value }).children(statuses[value].label)
          )
        )
    ),
    id: h.id("uptime-search"),
    label: "Search services",
    onRemove: () => Message.SelectedStatus({ status: "" }),
    onSearch: (value) => Message.UpdatedSearch({ value }),
    placeholder: "Search by service or namespace",
    search: q,
  });
});

const Services = UptimePage.fragment(
  (h, snapshot: UptimeSnapshot, selection: typeof Selection.Type | null) => {
    if (snapshot.services.length === 0) {
      return EmptyState(h, {
        icon: "activity",
        reason: "No workload readiness metrics were found in this window.",
      });
    }
    const { q, status } = h.props.route.search;
    const search = q?.trim().toLowerCase() ?? "";
    const services = snapshot.services.filter(
      (service) =>
        (!currentStatuses.some((state) => state === status) ||
          service.currentStatus === status) &&
        `${service.id} ${service.kind}`.toLowerCase().includes(search)
    );
    return h.div.class("uptime-services").children(
      Filters(h),
      services.length === 0
        ? EmptyState(h, {
            action: {
              label: "Clear filters",
              onClick: Message.ClearedFilters(),
            },
            icon: "search",
            reason: "No matching services.",
          })
        : h.section.attrs({ "aria-labelledby": "uptime-coverage" }).children(
            h.div.class("uptime-legend").children(
              h.h2
                .attrs({ id: "uptime-coverage" })
                .children(`Services (${services.length})`),
              h.div
                .attrs({
                  "aria-label": "Daily history legend",
                  role: "group",
                })
                .children(
                  historyStatuses.map((state) =>
                    StatusDot(h, statuses[state].kind, statuses[state].label)
                  )
                )
            ),
            h.ul
              .class("uptime-list")
              .children(
                services.map((service) => ServiceHistory(h, service, selection))
              )
          )
    );
  }
);

export const UptimePageLive = UptimePage.make({
  init: () => ({ selection: null }),
  update: {
    ClearedFilters: ($) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          q: undefined,
          status: undefined,
        }).pipe(Command.asNoop)
      ),
    FocusedDay: ($, { date, service }) =>
      $.evolve({ selection: { date, service } }),
    MovedDay: ($, { date, service }) =>
      $.evolve({ selection: { date, service } }).run(
        HtmlCommand.focus(dayRef(service, date), () =>
          Message.FocusedDay({ date, service })
        )
      ),
    SelectedStatus: ($, { status }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          status: status || undefined,
        }).pipe(Command.asNoop)
      ),
    SelectedWindow: ($, { days }) =>
      $.evolve({ selection: null }).run(
        Router.patchSearch(AppRoute, $.props.route, {
          days: days === 7 ? "7" : undefined,
        }).pipe(Command.asNoop)
      ),
    UpdatedSearch: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          q: value || undefined,
        }).pipe(Command.asNoop)
      ),
  },
  view: (h, { selection }) => {
    const window = h.props.route.search.days === "7" ? 7 : 30;
    const reading = readQuery(h.queries.uptime);
    const snapshot = reading.data?.windowDays === window ? reading.data : null;
    const canShow = snapshot?.metricsAvailable === true;
    let issue: string | null = null;
    if (reading.state === "down") {
      issue = "Uptime updates are paused.";
    } else if (snapshot?.metricsAvailable === false) {
      issue = "Readiness metrics are unavailable. Service uptime is unknown.";
    }
    const loading = issue === null && !canShow;
    return PageLayout(h, {
      actions: h.div
        .class("uptime-window")
        .attrs({ "aria-label": "Uptime window", role: "group" })
        .children(
          ([7, 30] as const).map((days) =>
            h.button
              .key(String(days))
              .attrs({
                "aria-pressed": days === window ? "true" : "false",
                type: "button",
              })
              .class("button", "button-secondary", "button-sm")
              .on("click", Message.SelectedWindow({ days }))
              .children(`${days} days`)
          )
        ),
      body: h.div
        .class("uptime-content")
        .children(
          h.p
            .class("muted")
            .children(
              "Based on hourly Kubernetes readiness samples, not endpoint checks. ",
              "Degraded means some instances were ready; only samples with none ready count as downtime. ",
              "Missing and scaled-to-zero hours are excluded. Dates are in UTC."
            ),
          loading
            ? SkeletonRows(h, { label: "Loading uptime history", rows: 3 })
            : null,
          canShow ? StatusSummary(h, snapshot) : null,
          canShow ? Services(h, snapshot, selection) : null
        ),
      layout: "dashboard",
      notice:
        issue === null
          ? undefined
          : InlineAlert(h, { kind: "warn", reason: issue }),
      title: "Uptime",
    });
  },
}).pipe(
  Component.provide(GetUptimeStatus.layer.pipe(Layer.provide(UptimeClientLive)))
);
