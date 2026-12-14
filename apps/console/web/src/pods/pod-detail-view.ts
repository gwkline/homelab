import type { EventsWatch } from "@homelab/api/events";
import type { PodDetailWatch } from "@homelab/api/machines";
import type { PodLogsWatch } from "@homelab/api/pod-logs";
import { Freshness } from "@homelab/design/Freshness";
import { PageHeader } from "@homelab/design/PageHeader";
import type { Pod } from "@homelab/domain/pod";
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { encodeWorkloadsSearch } from "../workloads/workloads-search.ts";
import { containerStateLabel, PodDiagnostics } from "./pod-diagnostics-view.ts";

export interface PodLogControls {
  readonly logsContainer: string | null;
  readonly logsFollow: boolean;
  readonly logsOpen: boolean;
  readonly logsPrevious: boolean;
  readonly logsSearch: string;
  readonly logsTailLines: 50 | 100 | 200;
}

export interface PodLogChange {
  readonly container?: string | null;
  readonly follow?: boolean;
  readonly open?: boolean;
  readonly previous?: boolean;
  readonly search?: string;
  readonly tailLines?: 50 | 100 | 200;
}

const readinessLabel = (ready: boolean | null) => {
  if (ready === null) {
    return "Unavailable";
  }
  return ready ? "Yes" : "No";
};

// oxlint-disable-next-line complexity -- keeps the identity facts and diagnostics together in the existing detail fragment.
export const PodDetail = <M>(
  // oxlint-disable-next-line complexity -- this typed read-only detail maps the finite Pod projection into labeled sections.
  h: Html.H<M>,
  watch: PodDetailWatch,
  namespace: string,
  name: string,
  eventReading: Reading<EventsWatch>,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) => {
  const { pod } = watch;
  const identity = h.dl.class("pod-detail-facts").children(
    h.div.children(
      h.dt.children("Namespace"),
      h.dd.children(
        h.a
          .attrs({ href: AppRoute.Namespace.href({ params: { namespace } }) })
          .children(namespace)
      )
    ),
    h.div.children(
      h.dt.children("Phase"),
      h.dd.children(pod?.phase ?? "Unavailable")
    ),
    h.div.children(
      h.dt.children("Created"),
      h.dd.children(localTimestamp(pod?.created))
    ),
    h.div.children(
      h.dt.children("Node"),
      h.dd.children(
        pod?.nodeName
          ? h.a
              .attrs({
                href: AppRoute.Machine.href({
                  params: { name: pod.nodeName },
                }),
              })
              .children(pod.nodeName)
          : "Unscheduled / unavailable"
      )
    ),
    h.div.children(
      h.dt.children("QoS class"),
      h.dd.children(pod?.qosClass ?? "Unavailable")
    ),
    h.div.children(
      h.dt.children("UID"),
      h.dd.children(pod?.uid ?? "Unavailable")
    )
  );
  const containerRows = (title: string, containers: Pod["containers"]) =>
    h.section.class("panel").children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children(title)),
      containers.length === 0
        ? h.p.children("No observed containers.")
        : h.div.class("pod-container-list").children(
            ...containers.map((container) =>
              h.article
                .key(container.name)
                .class("pod-container")
                .children(
                  h.h3.children(container.name),
                  h.dl.children(
                    h.div.children(
                      h.dt.children("Image"),
                      h.dd.children(container.image)
                    ),
                    h.div.children(
                      h.dt.children("Ready"),
                      h.dd.children(readinessLabel(container.ready))
                    ),
                    h.div.children(
                      h.dt.children("Restarts"),
                      h.dd.children(
                        container.restarts === null
                          ? "Unavailable"
                          : String(container.restarts)
                      )
                    ),
                    h.div.children(
                      h.dt.children("State"),
                      h.dd.children(containerStateLabel(container))
                    )
                  )
                )
            )
          )
    );
  return h.section.class("page pod-detail").children(
    PageHeader(h, {
      breadcrumbs: [
        {
          href: AppRoute.Pods.href({ search: { namespace } }),
          label: `Pods · ${namespace}`,
        },
        { label: name },
      ],
      title: name,
    }),
    h.div
      .class("pod-related")
      .attrs({ "aria-label": "Related resources" })
      .children(
        h.a
          .attrs({ href: AppRoute.Namespace.href({ params: { namespace } }) })
          .children(`Namespace ${namespace}`),
        ...(pod?.owners.map((owner) =>
          owner.controller
            ? h.a
                .attrs({
                  class: "pod-owner",
                  href: AppRoute.Workloads.href({
                    params: {
                      "*": `${namespace}/${owner.kind}/${owner.name}`,
                    },
                    search: {
                      state: encodeWorkloadsSearch({
                        uid: owner.uid ?? undefined,
                      }),
                    },
                  }),
                })
                .children(`${owner.kind} ${owner.name} · controller`)
            : h.span.class("pod-owner").children(`${owner.kind} ${owner.name}`)
        ) ?? [])
      ),
    watch.availability === "loading"
      ? h.p.attrs({ role: "status" }).children("Loading pod detail…")
      : null,
    watch.availability === "missing"
      ? h.div
          .attrs({ role: "alert" })
          .children(
            "This pod was not found in the live snapshot.",
            h.a
              .attrs({ href: AppRoute.Pods.href({ search: { namespace } }) })
              .children(" Back to namespace pods")
          )
      : null,
    watch.availability === "unavailable"
      ? h.p
          .attrs({ role: "alert" })
          .children(
            "Pod detail is unavailable because the watch has no current pod record."
          )
      : null,
    pod === null
      ? null
      : Freshness(h, {
          staleAfter: Number.MAX_SAFE_INTEGER,
          status:
            watch.status === "permission-denied" ? "denied" : watch.status,
        }),
    PodDiagnostics(
      h,
      pod,
      eventReading,
      namespace,
      name,
      logs,
      controls,
      onLogChange
    ),
    pod === null
      ? null
      : h.div
          .class("pod-detail-grid")
          .children(
            h.section
              .class("panel")
              .children(
                h.div
                  .class("panel-header")
                  .children(
                    h.h2.class("panel-title").children("Observed details")
                  ),
                identity
              ),
            h.section
              .class("panel")
              .children(
                h.div
                  .class("panel-header")
                  .children(h.h2.class("panel-title").children("Labels")),
                Object.keys(pod.labels).length > 0
                  ? h.dl
                      .class("pod-labels")
                      .children(
                        ...Object.entries(pod.labels).map(([key, value]) =>
                          h.div
                            .key(key)
                            .children(h.dt.children(key), h.dd.children(value))
                        )
                      )
                  : h.p.children("No allowlisted labels observed.")
              ),
            containerRows("Containers", pod.containers),
            containerRows("Init containers", pod.initContainers),
            h.section
              .class("panel")
              .children(
                h.div
                  .class("panel-header")
                  .children(h.h2.class("panel-title").children("Conditions")),
                pod.conditions.length
                  ? h.ul.children(
                      ...pod.conditions.map((condition) =>
                        h.li
                          .key(condition.type)
                          .children(
                            h.strong.children(condition.type),
                            ` · ${condition.status}`,
                            condition.reason ? ` · ${condition.reason}` : "",
                            condition.lastTransitionTime
                              ? ` · transitioned ${condition.lastTransitionTime}`
                              : ""
                          )
                      )
                    )
                  : h.p.children("No conditions observed.")
              )
          )
  );
};
