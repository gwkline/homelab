import { UptimeRpcs } from "@homelab/api/uptime";
import type { UptimeService } from "@homelab/api/uptime";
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
import { serviceOf } from "../service-catalog.ts";
import {
  currentStatuses,
  dayRef,
  historyStatuses,
  percent,
  ServiceHistory,
  statuses,
} from "./service-history.ts";
import { UptimeClient, UptimeClientLive } from "./uptime-client.ts";
import { UptimeFilters } from "./uptime-filters.ts";
import { Message } from "./uptime-message.ts";
import { summarizeServices } from "./uptime-summary.ts";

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

const StatusSummary = UptimePage.fragment(
  (h, services: readonly UptimeService[], sloTargetPercent: number) => {
    const { measuredCount, meetingCount, overallStatus, overallUptimePercent } =
      summarizeServices(services);
    return Panel(h, {
      children: SummaryStrip(h, {
        tiles: [
          { label: "Observed uptime", value: percent(overallUptimePercent) },
          { label: "SLO target", value: `${sloTargetPercent}%` },
          {
            label: "Meeting target",
            value:
              measuredCount === 0
                ? "No data"
                : `${meetingCount} of ${measuredCount}`,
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
  }
);

const Services = UptimePage.fragment(
  (
    h,
    scopedServices: readonly UptimeService[],
    hasServices: boolean,
    selection: typeof Selection.Type | null
  ) => {
    if (!hasServices) {
      return EmptyState(h, {
        icon: "activity",
        reason: "No workload readiness metrics were found in this window.",
      });
    }
    const { q, status } = h.props.route.search;
    const search = q?.trim().toLowerCase() ?? "";
    const services = scopedServices.filter((service) => {
      const { description, displayName } = serviceOf(service);
      return (
        (!currentStatuses.some((state) => state === status) ||
          service.currentStatus === status) &&
        `${service.id} ${service.kind} ${displayName} ${description ?? ""}`
          .toLowerCase()
          .includes(search)
      );
    });
    return h.div.class("uptime-services").children(
      UptimeFilters(h, h.props.route.search),
      services.length === 0
        ? EmptyState(h, {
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
          infra: undefined,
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
    ToggledInfrastructure: ($, { checked }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          infra: checked ? "all" : undefined,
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
    const services = snapshot?.services ?? [];
    const scopedServices =
      h.props.route.search.infra === "all"
        ? services
        : services.filter((service) => serviceOf(service).category === "app");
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
          loading
            ? SkeletonRows(h, { label: "Loading uptime history", rows: 3 })
            : null,
          canShow
            ? StatusSummary(h, scopedServices, snapshot.sloTargetPercent)
            : null,
          canShow
            ? Services(h, scopedServices, services.length > 0, selection)
            : null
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
