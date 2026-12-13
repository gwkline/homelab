import type { Html } from "effect/ui/html";

import type { Group } from "./workloads-model.ts";
import { healthOf, identity, linkTo } from "./workloads-model.ts";

export const WorkloadsList = <M>(
  h: Html.H<M>,
  sorted: readonly Group[],
  groups: readonly Group[]
) =>
  sorted.length === 0
    ? h.p
        .attrs({ role: "status" })
        .children(
          groups.length
            ? "No observed groups match this search and namespace."
            : "No pods are currently observed; workload inventory is unavailable."
        )
    : h.div
        .class("workloads-table-wrap")
        .children(
          h.table
            .attrs({ "aria-label": "Observed workload groups" })
            .children(
              h.thead.children(
                h.tr.children(
                  ...[
                    "Workload",
                    "Namespace",
                    "Kind",
                    "Replicas / observed pods",
                    "Created",
                    "Rollout / pod health",
                  ].map((value) => h.th.attrs({ scope: "col" }).children(value))
                )
              ),
              h.tbody.children(
                ...sorted.map((group) =>
                  h.tr
                    .key(identity(group))
                    .children(
                      h.th
                        .attrs({ scope: "row" })
                        .children(
                          h.a
                            .attrs({ href: linkTo(group) })
                            .children(group.name)
                        ),
                      h.td.children(group.namespace),
                      h.td.children(
                        group.kind === "Standalone"
                          ? "Standalone / unknown owner"
                          : group.kind
                      ),
                      h.td.children(
                        group.deployment
                          ? `${group.deployment.readyReplicas ?? "Unavailable"}/${group.deployment.desiredReplicas} ready · ${group.deployment.updatedReplicas ?? "Unavailable"} updated · ${group.deployment.availableReplicas ?? "Unavailable"} available`
                          : String(group.pods.length)
                      ),
                      h.td.children(
                        group.deployment?.created ??
                          group.pods.map((pod) => pod.created).toSorted()[0] ??
                          "Unavailable"
                      ),
                      h.td.children(
                        group.deployment
                          ? group.deployment.conditions
                              .map(
                                (condition) =>
                                  `${condition.type}: ${condition.status}${condition.reason ? ` (${condition.reason})` : ""}`
                              )
                              .join(" · ") ||
                              `${group.deployment.strategy} · rollout condition unavailable`
                          : healthOf(group.pods)
                      )
                    )
                )
              )
            )
        );
