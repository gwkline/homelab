import { Icon } from "@homelab/design/Icon";
import { StatusBadge } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import type {
  OverviewIncident,
  OverviewIncidents,
} from "./overview-incidents.ts";

const lastSeen = <M>(h: Html.H<M>, value: string | null | undefined) =>
  value
    ? h.span
        .class("incident-last-seen")
        .children(
          "Last seen ",
          h.time.attr("datetime", value).children(localTimestamp(value))
        )
    : null;

const incidentRow = <M>(h: Html.H<M>, item: OverviewIncident) => {
  const unknown = item.severity === "unknown";
  const label = h.span
    .class("finding-copy")
    .children(
      h.strong.children(item.name),
      h.span.children(item.kind, " · ", item.detail),
      lastSeen(h, item.lastSeenAt)
    );
  const icon = Icon(h, {
    name: unknown ? "clock" : "triangleAlert",
    size: "1.125rem",
  });
  const routes = item.affectedRoutes ?? [];
  const jump = item.href;
  const attrs = { "data-unknown": String(unknown) };
  const row = h.li.key(`${item.kind} ${item.name} ${jump ?? ""}`);
  if (routes.length > 0) {
    return row.children(
      h.details.class("incident-disclosure").children(
        h.summary
          .class("incident-row")
          .attrs(attrs)
          .children(
            icon,
            label,
            h.span
              .class("incident-route-count")
              .children(
                `${routes.length} affected ${routes.length === 1 ? "route" : "routes"}`,
                Icon(h, { name: "chevronDown" })
              )
          ),
        h.ul
          .class("incident-routes")
          .children(
            ...routes.map((route) =>
              h.li
                .key(route.id)
                .children(
                  h.strong.children(route.name),
                  route.strandedProxy
                    ? StatusBadge(h, "warn", "Stranded proxy")
                    : null,
                  route.strandedProxy && route.backendNode
                    ? h.span.children(`Backend runs on ${route.backendNode}`)
                    : null,
                  lastSeen(h, route.lastSeenAt)
                )
            )
          ),
        jump
          ? h.a
              .class("incident-detail-link")
              .attr("href", jump)
              .children("View machine")
          : null
      )
    );
  }
  return row.children(
    jump
      ? h.a
          .class("incident-row")
          .attrs({ ...attrs, href: jump })
          .children(icon, label, Icon(h, { name: "chevronRight" }))
      : h.div.class("incident-row").attrs(attrs).children(icon, label)
  );
};

export const attentionPanel = <M>(h: Html.H<M>, health: OverviewIncidents) =>
  h.section
    .class("overview-attention")
    .attrs({ "aria-labelledby": "overview-health" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.h2.attr("id", "overview-health").children(health.title),
          h.div
            .class("incident-links")
            .children(
              h.a
                .attr("href", "#overview-provenance")
                .children("Data provenance"),
              h.a.attr("href", AppRoute.Issues.href()).children("View issues")
            )
        ),
      h.p.attrs({ role: "status" }).children(health.coverage),
      ...[false, true].map((unknown) => {
        const items = health.incidents.filter(
          (item) => (item.severity === "unknown") === unknown
        );
        if (!items.length) {
          return null;
        }
        return h.div.children(
          unknown && items.length < health.incidents.length
            ? h.h3.children(`Awaiting updates (${items.length})`)
            : null,
          h.ul.children(...items.map((item) => incidentRow(h, item)))
        );
      })
    );
