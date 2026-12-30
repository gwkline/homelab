import { StatusBadge } from "@homelab/design/Status";
import type { PersonalCoverage } from "@homelab/domain/personal-coverage";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";

const states = {
  degraded: { kind: "warn", label: "Not ready" },
  ready: { kind: "ok", label: "Ready" },
  unknown: { kind: "unknown", label: "Unknown" },
} as const;

export const personalCoveragePanel = <M>(
  h: Html.H<M>,
  coverage: PersonalCoverage
) =>
  h.section
    .class("panel")
    .attrs({ "aria-label": "Personal coverage" })
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Personal coverage")),
      h.div.class("panel-body").children(
        h.p.children(
          "Partial: only the reviewed personal workloads are collected. Maintenance safety is unknown. Checked ",
          h.time
            .attr("datetime", coverage.observedAt)
            .children(localTimestamp(coverage.observedAt))
        ),
        h.ul.children(
          ...coverage.workloads.map(
            ({ desired, name, namespace, ready, state }) =>
              h.li
                .key(`${namespace}/${name}`)
                .children(
                  `${namespace}/${name} · `,
                  StatusBadge(h, states[state].kind, states[state].label),
                  state !== "unknown" && ` · ${ready} of ${desired} ready`
                )
          )
        )
      )
    );
