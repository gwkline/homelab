import { UptimeRpcs } from "@homelab/api/uptime";
import type { UptimeService } from "@homelab/api/uptime";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { PageLayout } from "@homelab/design/PageLayout";
import { SkeletonRows } from "@homelab/design/Skeleton";
import { StatusDot } from "@homelab/design/Status";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiRpc } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { serviceOf } from "../service-catalog.ts";
import {
  currentStatuses,
  dayRef,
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
  model: Schema.Struct({
    expandedService: Schema.NullOr(Schema.String),
    selection: Schema.NullOr(Selection),
  }),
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
    const status = statuses[overallStatus];
    return h.section
      .attrs({ "aria-label": "Service status" })
      .class("uptime-summary")
      .children(
        StatusDot(h, status.kind, status.label),
        h.span.children(
          h.strong.children(percent(overallUptimePercent)),
          " observed uptime"
        ),
        measuredCount === 0
          ? h.span.children(`${sloTargetPercent}% target`)
          : h.span.children(
              h.strong.children(`${meetingCount} of ${measuredCount}`),
              ` meet ${sloTargetPercent}% target`
            )
      );
  }
);

const Services = UptimePage.fragment(
  (
    h,
    scopedServices: readonly UptimeService[],
    hasServices: boolean,
    expandedService: string | null,
    selection: typeof Selection.Type | null
  ) => {
    if (!hasServices) {
      return EmptyState(h, {
        icon: "activity",
        reason: "No workload readiness metrics were found in this window.",
      });
    }
    const { infra, q, sort, status } = h.props.route.search;
    const search = q?.trim().toLowerCase() ?? "";
    const activeStatus = currentStatuses.find((state) => state === status);
    const matches = scopedServices.filter((service) => {
      const { description, displayName } = serviceOf(service);
      return (
        (activeStatus === undefined ||
          service.currentStatus === activeStatus) &&
        `${service.id} ${service.kind} ${displayName} ${description ?? ""}`
          .toLowerCase()
          .includes(search)
      );
    });
    let services = matches;
    if (sort === "name") {
      services = matches.toSorted((a, b) =>
        serviceOf(a).displayName.localeCompare(serviceOf(b).displayName)
      );
    } else if (sort === "uptime") {
      services = matches.toSorted(
        (a, b) => (a.uptimePercent ?? 101) - (b.uptimePercent ?? 101)
      );
    }
    return h.div.class("uptime-services").children(
      UptimeFilters(h, h.props.route.search),
      services.length === 0
        ? EmptyState(h, {
            action:
              q || activeStatus !== undefined || infra === "all"
                ? { label: "Reset filters", onClick: Message.ClearedFilters() }
                : {
                    label: "Show infrastructure",
                    onClick: Message.ToggledInfrastructure({ checked: true }),
                  },
            icon: "search",
            reason: "No matching services.",
          })
        : h.section
            .attrs({ "aria-labelledby": "uptime-coverage" })
            .class("uptime-collection")
            .children(
              h.div
                .class("uptime-row", "uptime-collection-head")
                .children(
                  h.h2
                    .attrs({ id: "uptime-coverage" })
                    .children(`Services (${services.length})`),
                  h.span.class("uptime-status").children("Current status"),
                  h.span
                    .class("uptime-preview-label")
                    .children("Daily history"),
                  h.span.class("uptime-value").children("Uptime")
                ),
              h.ul
                .attrs({ role: "list" })
                .class("uptime-list")
                .children(
                  services.map((service) =>
                    ServiceHistory(h, service, expandedService, selection)
                  )
                )
            )
    );
  }
);

export const UptimePageLive = UptimePage.make({
  init: () => ({ expandedService: null, selection: null }),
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
    SelectedSort: ($, { sort }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, { sort }).pipe(
          Command.asNoop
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
    ToggledService: ($, { service }) =>
      $.evolve({
        expandedService: $.model.expandedService === service ? null : service,
      }),
    UpdatedSearch: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          q: value || undefined,
        }).pipe(Command.asNoop)
      ),
  },
  view: (h, { expandedService, selection }) => {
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
            ? Services(
                h,
                scopedServices,
                services.length > 0,
                expandedService,
                selection
              )
            : null
        ),
      layout: "collection",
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
