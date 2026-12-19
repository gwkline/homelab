import type {
  DeploymentInventory,
  ReplicaSetInventory,
} from "@homelab/api/workloads";
import { PageLayout } from "@homelab/design/PageLayout";
import type { LabelSelector } from "@homelab/domain/replicaset";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { containerState } from "./readiness.ts";
import { ReadinessLine } from "./workloads-list.ts";
import type { Group } from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "./workloads-search.ts";
import type { WorkloadsSearch } from "./workloads-search.ts";
import { appStatusOf } from "./workloads-status.ts";

const Page = WorkloadsPageDef;
type WorkloadRoute = Extract<AppRoute, { _tag: "Workloads" }>;

const selectorText = (selector: LabelSelector) => {
  const labels = Object.entries(selector.matchLabels)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
  const expressions = selector.matchExpressions
    .map(
      (entry) =>
        `${entry.key} ${entry.operator}${entry.values.length ? ` ${entry.values.join(",")}` : ""}`
    )
    .join("; ");
  return [labels || "No match labels", expressions].filter(Boolean).join("; ");
};

const DeploymentFields = Page.fragment((h, deployment: DeploymentInventory) =>
  h.div.children(
    h.dl.children(
      h.div.children(
        h.dt.children("Desired replicas"),
        h.dd.children(String(deployment.desiredReplicas))
      ),
      h.div.children(
        h.dt.children("Updated replicas"),
        h.dd.children(String(deployment.updatedReplicas ?? "Unavailable"))
      ),
      h.div.children(
        h.dt.children("Ready replicas"),
        h.dd.children(String(deployment.readyReplicas ?? "Unavailable"))
      ),
      h.div.children(
        h.dt.children("Available replicas"),
        h.dd.children(String(deployment.availableReplicas ?? "Unavailable"))
      ),
      h.div.children(
        h.dt.children("Generation"),
        h.dd.children(
          `${deployment.generation} · observed ${deployment.observedGeneration ?? "unknown"}`
        )
      ),
      h.div.children(
        h.dt.children("Strategy"),
        h.dd.children(deployment.strategy)
      ),
      h.div.children(
        h.dt.children("Selector"),
        h.dd.children(
          deployment.selector
            ? selectorText(deployment.selector)
            : "Unavailable"
        )
      ),
      h.div.children(
        h.dt.children("Created"),
        h.dd.children(localTimestamp(deployment.created))
      ),
      h.div.children(
        h.dt.children("Rollout conditions"),
        h.dd.children(
          (deployment.conditions.length
            ? deployment.conditions.map(
                (condition) =>
                  `${condition.type}: ${condition.status}${condition.reason ? ` (${condition.reason})` : ""}`
              )
            : ["No conditions reported"]
          ).join(" · ")
        )
      )
    )
  )
);

const ReplicaSetFields = Page.fragment((h, replicaSet: ReplicaSetInventory) =>
  h.dl.children(
    h.div.children(
      h.dt.children("Desired replicas"),
      h.dd.children(String(replicaSet.desiredReplicas))
    ),
    h.div.children(
      h.dt.children("Ready replicas"),
      h.dd.children(String(replicaSet.readyReplicas ?? "Unavailable"))
    ),
    h.div.children(
      h.dt.children("Available replicas"),
      h.dd.children(String(replicaSet.availableReplicas ?? "Unavailable"))
    ),
    h.div.children(
      h.dt.children("Owner"),
      h.dd.children(replicaSet.owner ?? "Unknown")
    ),
    h.div.children(
      h.dt.children("Selector"),
      h.dd.children(selectorText(replicaSet.selector))
    ),
    h.div.children(
      h.dt.children("Created"),
      h.dd.children(localTimestamp(replicaSet.created))
    ),
    h.div.children(
      h.dt.children("Conditions"),
      h.dd.children(
        replicaSet.conditions
          .map((condition) => `${condition.type}: ${condition.status}`)
          .join(" · ") || "No conditions reported"
      )
    )
  )
);

const OwnedReplicaSets = Page.fragment(
  (h, replicaSets: readonly ReplicaSetInventory[], search: WorkloadsSearch) =>
    h.div.children(
      h.h2.children("Owned ReplicaSets"),
      h.ul.children(
        ...replicaSets.map((replicaSet) =>
          h.li
            .key(replicaSet.uid ?? `${replicaSet.namespace}/${replicaSet.name}`)
            .children(
              h.a
                .attrs({
                  href: AppRoute.Workloads.href({
                    params: {
                      "*": `${replicaSet.namespace}/ReplicaSet/${replicaSet.name}`,
                    },
                    search: {
                      state: encodeWorkloadsSearch({
                        ...search,
                        uid: replicaSet.uid,
                      }),
                    },
                  }),
                })
                .children(replicaSet.name),
              ` · ${replicaSet.readyReplicas ?? "Unavailable"}/${replicaSet.desiredReplicas} ready · created ${localTimestamp(replicaSet.created)}`
            )
        )
      )
    )
);

export const WorkloadDetail = Page.fragment(
  (
    h,
    options: {
      route: WorkloadRoute;
      groups: readonly Group[];
      statusSummary: string;
    }
  ) => {
    const { route, groups } = options;
    const [namespace, kind, name] = route.params["*"].split("/");
    const search = decodeWorkloadsSearch(route.search.state);
    const candidates = groups.filter(
      (group) =>
        group.namespace === namespace &&
        group.kind === kind &&
        group.name === name
    );
    const selected =
      candidates.find((group) => (group.uid ?? undefined) === search.uid) ??
      (search.uid === undefined && candidates.length === 1
        ? candidates[0]
        : undefined);
    return PageLayout(h, {
      body: selected
        ? h.div.class("app-detail").children(
            ReadinessLine(h, selected),
            h.h2.children("Instances"),
            selected.pods.length === 0
              ? h.p.children("No instances observed.")
              : null,
            h.ul.class("app-instances").children(
              ...selected.pods
                .toSorted((a, b) => a.name.localeCompare(b.name))
                .map((pod) =>
                  h.li.key(`${pod.namespace}/${pod.name}`).children(
                    h.a
                      .attrs({
                        href: AppRoute.Pod.href({
                          params: {
                            name: pod.name,
                            namespace: pod.namespace,
                          },
                        }),
                      })
                      .children(pod.name),
                    h.span.children(
                      containerState({ kind: selected.kind, pods: [pod] }).label
                    ),

                    pod.nodeName === null
                      ? null
                      : h.a
                          .attrs({
                            href: AppRoute.Machine.href({
                              params: { name: pod.nodeName },
                            }),
                          })
                          .children(pod.nodeName)
                  )
                )
            ),
            h.details
              .class("app-diagnostics")
              .children(
                h.summary.children("Technical details"),
                h.dl.children(
                  h.div.children(
                    h.dt.children("Kind"),
                    h.dd.children(selected.kind)
                  ),
                  h.div.children(
                    h.dt.children("Group identity UID"),
                    h.dd.children(selected.uid ?? "Unavailable")
                  ),
                  h.div.children(
                    h.dt.children("Pod-derived health"),
                    h.dd.children(appStatusOf(selected.pods))
                  ),
                  h.div.children(
                    h.dt.children("Observed member pods"),
                    h.dd.children(String(selected.pods.length))
                  )
                ),
                selected.deployment
                  ? DeploymentFields(h, selected.deployment)
                  : null,
                selected.replicaSet
                  ? ReplicaSetFields(h, selected.replicaSet)
                  : null,
                selected.deployment
                  ? OwnedReplicaSets(h, selected.replicaSets ?? [], search)
                  : null
              )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              candidates.length > 1
                ? "Multiple observed owners share this name. Open a UID-scoped link from the collection."
                : "This owner is not present in the current observed inventory."
            ),
      breadcrumbs: [
        {
          href: AppRoute.Workloads.href({
            params: { "*": "" },
            search: {
              state: encodeWorkloadsSearch({ ...search, uid: undefined }),
            },
          }),
          label: "Apps",
        },
        { label: namespace ?? "Namespace unavailable" },
      ],
      layout: "detail",
      notice: options.statusSummary
        ? h.p
            .class("app-notice")
            .attrs({ role: "status" })
            .children(options.statusSummary)
        : null,
      title: name || "App",
    });
  }
);

export const RetryDeniedWorkloadFeed = Page.fragment((h) =>
  h.a.attrs({ href: globalThis.location.href }).children("Retry")
);
