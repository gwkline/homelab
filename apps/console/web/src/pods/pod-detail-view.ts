import type { EventsWatch } from "@homelab/api/events";
import type { PodDetailWatch } from "@homelab/api/machines";
import type { PodLogsWatch } from "@homelab/api/pod-logs";
import { Freshness } from "@homelab/design/Freshness";
import { PageLayout } from "@homelab/design/PageLayout";
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { encodeWorkloadsSearch } from "../workloads/workloads-search.ts";
import { PodDiagnostics } from "./pod-diagnostics-view.ts";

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

const PodIdentity = <M>(
  h: Html.H<M>,
  pod: PodDetailWatch["pod"],
  namespace: string
) =>
  h.dl.class("pod-detail-facts").children(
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

const PodState = <M>(h: Html.H<M>, pod: NonNullable<PodDetailWatch["pod"]>) => {
  const waiting = pod.containers.find(
    (container) => container.state?._tag === "Waiting"
  );
  const ready = pod.containers.filter(
    (container) => container.ready === true
  ).length;
  const unknown = pod.containers.some((container) => container.ready === null);
  let state = pod.phase ?? "State unavailable";
  if (pod.phase === "Succeeded") {
    state = "Completed";
  } else if (waiting?.state?._tag === "Waiting") {
    state = waiting.state.reason ?? "Waiting";
  }
  return h.div.class("pod-state").children(
    h.strong.children(state),
    pod.nodeName
      ? h.a
          .attrs({
            href: AppRoute.Machine.href({ params: { name: pod.nodeName } }),
          })
          .children(pod.nodeName)
      : h.span.children("Unscheduled"),
    pod.phase === "Succeeded" || pod.phase === "Failed"
      ? null
      : h.span.children(
          unknown || pod.containers.length === 0
            ? "Readiness unavailable"
            : `${ready}/${pod.containers.length} containers ready`
        )
  );
};

export const PodDetail = <M>(
  h: Html.H<M>,
  watch: PodDetailWatch,
  breadcrumb: { href: string; label: string },
  namespace: string,
  name: string,
  eventReading: Reading<EventsWatch>,
  logs: AsyncResult.AsyncResult<PodLogsWatch, unknown>,
  controls: PodLogControls,
  onLogChange: (change: PodLogChange) => M
) => {
  const { pod } = watch;
  return PageLayout(h, {
    body: h.div.class("pod-detail").children(
      pod ? PodState(h, pod) : null,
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
              : h.span
                  .class("pod-owner")
                  .children(`${owner.kind} ${owner.name}`)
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
      pod === null || watch.status === "live"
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
              h.details.children(
                h.summary.children("Pod details and labels"),
                PodIdentity(h, pod, namespace),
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
              pod.conditions.length
                ? h.section.children(
                    h.h2.children("Conditions"),
                    h.ul.children(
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
                  )
                : null
            )
    ),
    breadcrumbs: [breadcrumb, { label: name }],
    layout: "detail",
    title: name,
  });
};
