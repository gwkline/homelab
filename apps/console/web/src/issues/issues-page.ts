import type { PodsWatch } from "@homelab/api/machines";
import { Component, Command, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { matchesPodIssue, podIssuesOf } from "./issues-data.ts";
import type { PodIssueKind } from "./issues-data.ts";
import { IssuesPageDef } from "./issues-page-def.ts";
import { IssuesQueries } from "./queries.ts";

import "./issues.css";

const Page = IssuesPageDef;

const IssuesTitle = <M>(h: Html.H<M>) =>
  h.header
    .class("pageheader")
    .children(
      h.div
        .class("pageheader-main")
        .children(h.h1.class("page-title").children("Pod issues"))
    );

const issueLabels: Record<PodIssueKind, string> = {
  restarts: "Observed restarts",
  unhealthy: "Unhealthy",
  unready: "Unready",
  unscheduled: "Unscheduled",
};

const statusText = (status: PodsWatch["status"]): string => {
  if (status === "live") {
    return "Live pod stream";
  }
  if (status === "reconnecting") {
    return "Reconnecting · showing last observed pods";
  }
  return "Pod access denied · showing last observed pods";
};

const issueKindOf = (value: string): PodIssueKind | undefined =>
  value === "unhealthy" ||
  value === "unscheduled" ||
  value === "unready" ||
  value === "restarts"
    ? value
    : undefined;

const Issues = Page.fragment((h, watch: PodsWatch, route: AppRoute) => {
  if (route._tag !== "Issues") {
    return h.p.attr("role", "status").children("Opening Pod issues…");
  }
  const { search } = route;
  const issues = podIssuesOf(watch.pods);
  const namespaces = [
    ...new Set(watch.pods.map((pod) => pod.namespace)),
  ].toSorted();
  const matching = issues
    .filter((issue) =>
      matchesPodIssue(issue, {
        filter: search.filter ?? "",
        namespace: search.namespace,
        status: search.status,
      })
    )
    .toSorted((a, b) =>
      `${a.pod.namespace}/${a.pod.name}`.localeCompare(
        `${b.pod.namespace}/${b.pod.name}`
      )
    );
  return h.section.class("page issues-page").children(
    IssuesTitle(h),
    h.p
      .class("issues-description")
      .children(
        "Current observations from the shared Pod stream. Restarts are shown as observed counts and do not by themselves mean a Pod is failing."
      ),
    h.div.class("issues-controls").children(
      h.label.children(
        h.span.children("Search pod issues"),
        h.input
          .attrs({
            placeholder: "Pod, namespace, node or waiting reason",
            type: "search",
            value: search.filter ?? "",
          })
          .on("input", ({ value }) => ({
            _tag: "SearchChanged" as const,
            filter: value || undefined,
          }))
      ),
      h.label.children(
        h.span.children("Namespace"),
        h.select
          .attrs({ "aria-label": "Namespace" })
          .value(search.namespace ?? "")
          .on("change", ({ value }) => ({
            _tag: "SearchChanged" as const,
            namespace: value || undefined,
          }))
          .children(
            h.option.attrs({ value: "" }).children("All observed namespaces"),
            ...(search.namespace && !namespaces.includes(search.namespace)
              ? [
                  h.option
                    .attrs({ value: search.namespace })
                    .children(search.namespace),
                ]
              : []),
            ...namespaces.map((namespace) =>
              h.option.attrs({ value: namespace }).children(namespace)
            )
          )
      ),
      h.label.children(
        h.span.children("Issue filter"),
        h.select
          .attrs({ "aria-label": "Issue filter" })
          .value(search.status ?? "")
          .on("change", ({ value }) => ({
            _tag: "SearchChanged" as const,
            status: issueKindOf(value),
          }))
          .children(
            h.option.attrs({ value: "" }).children("All observed signals"),
            ...(
              ["unhealthy", "unscheduled", "unready", "restarts"] as const
            ).map((kind) =>
              h.option.attrs({ value: kind }).children(issueLabels[kind])
            )
          )
      )
    ),
    h.p
      .attrs({ "aria-live": "polite", role: "status" })
      .class("issues-freshness")
      .children(
        `${statusText(watch.status)} · last update ${watch.lastUpdatedAt ?? "unknown"} · ${matching.length} of ${issues.length} Pods with observed issue signals`
      ),
    matching.length === 0
      ? h.p
          .class("issues-empty")
          .attrs({ role: "status" })
          .children(
            issues.length === 0
              ? "No current Pod issue signals are observed. This page does not show Kubernetes Events or historical incidents."
              : "No Pod issue signals match the current filters."
          )
      : h.div.class("issues-list").children(
          matching.map(({ kinds, pod }) =>
            h.article
              .key(`${pod.namespace}/${pod.name}`)
              .class("issues-card")
              .children(
                h.div.class("issues-heading").children(
                  h.h2.children(
                    h.a
                      .attrs({
                        href: AppRoute.Pod.href({
                          params: {
                            name: pod.name,
                            namespace: pod.namespace,
                          },
                        }),
                      })
                      .children(pod.name)
                  ),
                  h.span.class("issues-namespace").children(pod.namespace)
                ),
                h.ul
                  .class("issues-signals")
                  .children(
                    kinds.map((kind) =>
                      h.li
                        .key(kind)
                        .children(
                          issueLabels[kind],
                          kind === "restarts" ? `: ${pod.restarts}` : ""
                        )
                    )
                  ),
                h.dl.children(
                  h.dt.children("Phase"),
                  h.dd.children(pod.phase),
                  h.dt.children("Readiness"),
                  h.dd.children(
                    pod.totalContainers === 0 || pod.readyContainers === null
                      ? "Unavailable"
                      : `${pod.readyContainers}/${pod.totalContainers} containers ready`
                  ),
                  h.dt.children("Waiting reason"),
                  h.dd.children(pod.waitingReason ?? "None observed"),
                  h.dt.children("Node"),
                  h.dd.children(pod.nodeName ?? "Not assigned"),
                  h.dt.children("Restarts"),
                  h.dd.children(
                    pod.restarts === null ? "Unavailable" : String(pod.restarts)
                  )
                ),
                h.a
                  .class("issues-details")
                  .attrs({
                    href: AppRoute.Pod.href({
                      params: { name: pod.name, namespace: pod.namespace },
                    }),
                  })
                  .children(`Open ${pod.namespace}/${pod.name} details`),
                h.a
                  .class("issues-details")
                  .attrs({
                    href: AppRoute.Events.href({
                      search: {
                        involved: `Pod/${pod.name}`,
                        objectNamespace: pod.namespace,
                      },
                    }),
                  })
                  .children(`Show Events for ${pod.namespace}/${pod.name}`)
              )
          )
        )
  );
});

const IssuesPage = Page.make({
  init: () => ({ version: 0 }),
  update: {
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Issues") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { ...route.search, ...next },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  view: (h) => {
    const reading = readStream(h.queries.pods);
    if (
      reading.data === null ||
      (reading.data.status === "permission-denied" &&
        reading.data.lastUpdatedAt === null)
    ) {
      const denied = reading.data?.status === "permission-denied";
      return h.section
        .class("page issues-page")
        .children(
          IssuesTitle(h),
          reading.state === "down" || denied
            ? h.div
                .attrs({ role: "alert" })
                .children(
                  h.p.children(
                    denied
                      ? "Pod access denied. Reload to retry the shared Pod watch."
                      : "Pod data is unavailable. Reload to retry the shared Pod watch."
                  ),
                  h.a
                    .attrs({ href: globalThis.location.href })
                    .children("Retry")
                )
            : h.p
                .attrs({ role: "status" })
                .children("Loading the shared Pod watch…")
        );
    }
    if (reading.data.lastUpdatedAt === null && reading.state !== "down") {
      return h.section
        .class("page issues-page")
        .children(
          IssuesTitle(h),
          h.p
            .attrs({ role: "status" })
            .children("Waiting for the initial Pod snapshot…")
        );
    }
    const watch =
      reading.state === "down"
        ? { ...reading.data, status: "reconnecting" as const }
        : reading.data;
    return Issues(h, watch, h.props.route);
  },
});

export const IssuesPageLive = IssuesPage.pipe(Component.provide(IssuesQueries));
