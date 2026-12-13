import { PageHeader } from "@homelab/design/PageHeader";

import { AppRoute } from "../registry/routes.ts";
import { healthOf } from "./workloads-model.ts";
import type { Group } from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";
import { decodeWorkloadsSearch } from "./workloads-search.ts";

const Page = WorkloadsPageDef;
type WorkloadRoute = Extract<AppRoute, { _tag: "Workloads" }>;

export const WorkloadDetail = Page.fragment(
  (h, options: { route: WorkloadRoute; groups: readonly Group[] }) => {
    const { route, groups } = options;
    const [namespace, kind, name] = route.params["*"].split("/");
    const search = decodeWorkloadsSearch(route.search.state);
    const isDetail =
      namespace !== undefined && kind !== undefined && name !== undefined;
    const candidates = groups.filter(
      (group) =>
        isDetail &&
        group.namespace === namespace &&
        group.kind === kind &&
        group.name === name
    );
    const selected =
      candidates.find((group) => (group.uid ?? undefined) === search.uid) ??
      (search.uid === undefined && candidates.length === 1
        ? candidates[0]
        : undefined);
    return h.section.class("page workloads-page").children(
      PageHeader(h, {
        breadcrumbs: [
          {
            href: AppRoute.Workloads.href({ params: { "*": "" } }),
            label: "Workloads",
          },
          { label: namespace ?? "Namespace unavailable" },
        ],
        title: `${kind ?? "Workload"} ${name ?? ""}`,
      }),
      selected
        ? h.div.children(
            h.p
              .class("workloads-note")
              .children(
                "Observed pod group · controller/spec/rollout inventory unavailable from the current feed."
              ),
            h.dl.children(
              h.div.children(
                h.dt.children("Namespace"),
                h.dd.children(selected.namespace)
              ),
              h.div.children(
                h.dt.children("Group identity UID"),
                h.dd.children(selected.uid ?? "Unavailable")
              ),
              h.div.children(
                h.dt.children("Pod-derived health"),
                h.dd.children(healthOf(selected.pods))
              ),
              h.div.children(
                h.dt.children("Observed member pods"),
                h.dd.children(String(selected.pods.length))
              )
            ),
            h.h2.children("Member pods"),
            h.ul.children(
              ...selected.pods
                .toSorted((a, b) => a.name.localeCompare(b.name))
                .map((pod) =>
                  h.li.key(`${pod.namespace}/${pod.name}`).children(
                    h.a
                      .attrs({
                        href: AppRoute.Pod.href({
                          params: { name: pod.name, namespace: pod.namespace },
                        }),
                      })
                      .children(pod.name),
                    ` · ${pod.phase} · ${pod.restarts === null ? "restarts unavailable" : `${pod.restarts} restarts`}`,
                    pod.nodeName === null ? " · node unavailable" : " · ",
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
            )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              candidates.length > 1
                ? "Multiple observed owners share this name. Open a UID-scoped link from the collection."
                : "This owner is not present in the current observed pod snapshot."
            )
    );
  }
);
