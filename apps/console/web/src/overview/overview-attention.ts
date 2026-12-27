import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import type { healthOf } from "./overview-health.ts";
import type { Incident } from "./overview-incidents.ts";

export const attentionPanel = <M>(
  h: Html.H<M>,
  health: Omit<ReturnType<typeof healthOf>, "findings"> & {
    readonly findings: readonly Incident[];
  },
  lost: readonly string[] = []
) =>
  h.section
    .class("overview-attention")
    .attrs({ "aria-labelledby": "overview-health" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.h2.attr("id", "overview-health").children(health.title),
          h.a.attr("href", AppRoute.Issues.href()).children("View issues")
        ),
      h.p.attrs({ role: "status" }).children(health.coverage),
      ...lost.map((line) => h.p.key(line).children(line)),
      ...[false, true].map((unknown) => {
        const items = health.findings.filter(
          (item) => item.unknown === unknown
        );
        if (!items.length) {
          return null;
        }
        return h.div.children(
          unknown && items.length < health.findings.length
            ? h.h3.children(`Awaiting updates (${items.length})`)
            : null,
          h.ul.children(
            ...items.map((item) =>
              h.li.key(`${item.href} ${item.name}`).children(
                h.a
                  .attrs({
                    "data-unknown": String(item.unknown),
                    href: item.href,
                  })
                  .children(
                    Icon(h, {
                      name: item.unknown ? "clock" : "triangleAlert",
                      size: "1.125rem",
                    }),
                    h.span
                      .class("finding-copy")
                      .children(
                        h.strong.children(item.name),
                        h.span.children(item.kind, " · ", item.detail)
                      ),
                    Icon(h, { name: "chevronRight" })
                  ),
                item.affected.length
                  ? h.details.children(
                      h.summary.children(
                        `Affected (${item.affected.length})`,
                        item.lastSeen
                          ? ` · not ready since ${localTimestamp(item.lastSeen)}`
                          : ""
                      ),
                      h.ul.children(
                        ...item.affected.map((affected) =>
                          h.li
                            .key(`${affected.name} ${affected.detail}`)
                            .children(affected.name, ": ", affected.detail)
                        )
                      )
                    )
                  : null
              )
            )
          )
        );
      })
    );
