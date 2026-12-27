import { Button } from "@homelab/design/Button";
import { Status } from "@homelab/design/Status";
import { simulateOfflineImpact } from "@homelab/domain/machine-fleet";

import { AppRoute } from "../registry/routes.ts";
import { timeLabel } from "./fleet-evidence.ts";
import { MachineMessage, MachinePageDef } from "./machine-page-def.ts";

const groups = [
  ["Confirmed survivors", "confirmedSurvivors"],
  ["Single-host / pinned outages", "singleHostOrPinnedOutages"],
  ["Capacity blockers", "capacityBlockers"],
  ["Dependent routes", "dependentRoutes"],
  ["Unknowns", "unknowns"],
] as const;

const quorumStatus = {
  "quorum-loss": { kind: "danger", label: "Quorum loss" },
  safe: { kind: "ok", label: "Quorum retained in this assessment" },
  "single-server-risk": { kind: "warn", label: "Single-server risk" },
  unknown: { kind: "unknown", label: "Quorum unknown" },
} as const;

const votingServers = (
  quorum: ReturnType<typeof simulateOfflineImpact>["quorumImpact"]
) => {
  const { votingServersRemaining: remaining, votingServersTotal: total } =
    quorum;
  if (remaining === "unknown") {
    return "Unknown";
  }
  return total === "unknown" ? String(remaining) : `${remaining} of ${total}`;
};

const Assessment = MachinePageDef.fragment(
  (h, impact: ReturnType<typeof simulateOfflineImpact>) => {
    const quorum = impact.quorumImpact;
    const { kind, label } = quorumStatus[quorum.status];
    return h.div.children(
      h.p
        .class("muted")
        .children(
          "Assessed ",
          h.time
            .attr("datetime", impact.assessedAt)
            .children(timeLabel(impact.assessedAt))
        ),
      h.div
        .class("machine-fleet-grid")
        .children(
          ...groups.map(([group, key]) =>
            h.div
              .key(key)
              .children(
                h.h3.children(group),
                impact[key].length === 0
                  ? h.p.class("muted").children("None reported")
                  : h.ul.children(
                      ...impact[key].map((item, index) =>
                        h.li
                          .key(`${item.name}:${index}`)
                          .children(
                            item.targetHref === undefined
                              ? h.strong.children(item.name)
                              : h.a
                                  .attr("href", item.targetHref)
                                  .children(item.name),
                            ` — ${item.reason}`
                          )
                      )
                    )
              )
          ),
          h.div.children(
            h.h3.children("Same-host replicas"),
            impact.sameHostReplicas.length === 0
              ? h.p.class("muted").children("None reported")
              : h.ul.children(
                  ...impact.sameHostReplicas.map(
                    ({ workload, replicaCount, detail }) =>
                      h.li
                        .key(workload)
                        .children(
                          `${workload}: ${replicaCount} on this host. ${detail}`
                        )
                  )
                )
          ),
          h.div.children(
            h.h3.children("Quorum impact"),
            Status(h, kind, label),
            h.p.children(quorum.summary),
            h.p
              .class("muted")
              .children("Voting servers remaining: ", votingServers(quorum))
          ),
          h.div.children(
            h.h3.children("Maintenance blockers"),
            impact.maintenanceBlockers.length === 0
              ? h.p.class("muted").children("None reported")
              : h.ul.children(
                  ...impact.maintenanceBlockers.map(
                    ({ code, summary, observedAt }) =>
                      h.li
                        .key(`${code}:${observedAt}`)
                        .children(
                          summary,
                          " · Observed ",
                          h.time
                            .attr("datetime", observedAt)
                            .children(timeLabel(observedAt))
                        )
                  )
                )
          )
        )
    );
  }
);

export const OfflinePreview = MachinePageDef.fragment(
  (
    h,
    machineName: string,
    expanded: boolean,
    evidence: Parameters<typeof simulateOfflineImpact> | null
  ) =>
    h.div.class("machine-offline-preview").children(
      Button(h, {
        label: "What if this host is offline?",
        onClick: MachineMessage.ToggledOfflinePreview(),
        size: "sm",
      }).attrs({
        "aria-controls": "machine-offline-assessment",
        "aria-expanded": expanded ? "true" : "false",
      }),
      h.div
        .attrs({
          hidden: expanded ? undefined : "",
          id: "machine-offline-assessment",
        })
        .children(
          expanded
            ? [
                evidence === null
                  ? h.p.children(
                      "Offline impact is unknown without a current assessment for this machine."
                    )
                  : Assessment(h, simulateOfflineImpact(...evidence)),
                h.nav
                  .attrs({ "aria-label": "Offline impact details" })
                  .class("machine-fleet-links")
                  .children(
                    h.a
                      .attr("href", AppRoute.Pods.href())
                      .children("Workloads"),
                    h.a
                      .attr(
                        "href",
                        AppRoute.Storage.href({ search: { node: machineName } })
                      )
                      .children("Storage"),
                    h.a.attr("href", AppRoute.Uptime.href()).children("Uptime")
                  ),
              ]
            : null
        )
    )
);
