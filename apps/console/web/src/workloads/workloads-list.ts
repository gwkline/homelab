import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import type { Group } from "./workloads-model.ts";
import { healthOf, identity, linkTo } from "./workloads-model.ts";

const statusOf = (group: Group): string => {
  const { deployment } = group;
  if (!deployment) {
    return healthOf(group.pods);
  }
  if (deployment.desiredReplicas === 0) {
    return "Scaled to zero";
  }
  const condition = deployment.conditions.find(
    (item) =>
      item.status === "False" &&
      (item.type === "Available" || item.type === "Progressing")
  );
  if (condition?.reason) {
    return condition.reason.replaceAll(
      /(?<lower>[a-z])(?<upper>[A-Z])/gu,
      "$<lower> $<upper>"
    );
  }
  if (deployment.readyReplicas === undefined) {
    return "Readiness unavailable";
  }
  return deployment.readyReplicas < deployment.desiredReplicas
    ? "Rollout in progress"
    : "Available";
};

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
                    "Readiness / pods",
                    "Created",
                    "Status",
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
                      h.td
                        .attrs({ "data-label": "Namespace" })
                        .children(group.namespace),
                      h.td
                        .children(
                          group.kind === "Standalone"
                            ? "Standalone / unknown owner"
                            : group.kind
                        )
                        .attrs({ "data-label": "Kind" }),
                      h.td
                        .attrs({ "data-label": "Readiness / pods" })
                        .children(
                          group.deployment
                            ? `${group.deployment.readyReplicas ?? "Unavailable"}/${group.deployment.desiredReplicas} ready · ${group.deployment.updatedReplicas ?? "Unavailable"} updated · ${group.deployment.availableReplicas ?? "Unavailable"} available`
                            : String(group.pods.length)
                        ),
                      h.td
                        .attrs({ "data-label": "Created" })
                        .children(
                          localTimestamp(
                            group.deployment?.created ??
                              group.pods.map((pod) => pod.created).toSorted()[0]
                          )
                        ),
                      h.td
                        .attrs({ "data-label": "Status" })
                        .children(statusOf(group))
                    )
                )
              )
            )
        );
