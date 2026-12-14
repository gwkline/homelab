import type { PodsWatch } from "@homelab/api/machines";
import { Component, Command, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { issueSummaryOf, matchesPodIssue, podIssuesOf } from "./issues-data.ts";
import { IssuesFilters } from "./issues-filters.ts";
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
        .children(h.h1.class("page-title").children("Issues"))
    );

const statusText = (status: PodsWatch["status"]): string => {
  if (status === "live") {
    return "Live pod stream";
  }
  if (status === "reconnecting") {
    return "Reconnecting · showing last observed pods";
  }
  return "Pod access denied · showing last observed pods";
};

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
    h.details
      .class("issues-scope")
      .children(
        h.summary.children("About issue signals"),
        h.p.children(
          "Issues use the current Pod watch. Restart counts alone do not mean a Pod is failing. Kubernetes Events remain on the Events page."
        )
      ),
    IssuesFilters(h, { namespaces, route }),
    h.p
      .attrs({ "aria-live": "polite", role: "status" })
      .class("issues-freshness")
      .children(
        `${watch.status === "live" ? "" : `${statusText(watch.status)} · `}${matching.length} current issue${matching.length === 1 ? "" : "s"}`
      ),
    matching.length === 0
      ? h.p
          .class("issues-empty")
          .attrs({ role: "status" })
          .children(
            issues.length === 0
              ? "No current Pod issue signals are observed. This page does not show Kubernetes Events or historical incidents."
              : "No current issues match the filters."
          )
      : h.ul.class("issues-list").children(
          matching.map(({ kinds, pod }) =>
            h.li
              .key(`${pod.namespace}/${pod.name}`)
              .class("issues-row")
              .children(
                h.div.class("issues-identity").children(
                  h.a
                    .attrs({
                      href: AppRoute.Pod.href({
                        params: { name: pod.name, namespace: pod.namespace },
                      }),
                    })
                    .children(pod.name),
                  h.span.children(pod.namespace)
                ),
                h.div
                  .class("issues-primary")
                  .children(
                    h.strong.children(issueSummaryOf({ kinds, pod })),
                    pod.nodeName === null
                      ? null
                      : h.span.children(`Node ${pod.nodeName}`),
                    pod.restarts === null || pod.restarts === 0
                      ? null
                      : h.span.children(`${pod.restarts} restarts observed`)
                  ),
                h.details
                  .class("issues-technical")
                  .children(
                    h.summary.children("Details"),
                    h.dl.children(
                      h.dt.children("Phase"),
                      h.dd.children(pod.phase),
                      h.dt.children("Container readiness"),
                      h.dd.children(
                        pod.totalContainers === 0 ||
                          pod.readyContainers === null
                          ? "Not reported"
                          : `${pod.readyContainers}/${pod.totalContainers}`
                      ),
                      h.dt.children("Waiting reason"),
                      h.dd.children(pod.waitingReason ?? "None reported"),
                      h.dt.children("Node"),
                      h.dd.children(pod.nodeName ?? "Not assigned"),
                      h.dt.children("Restarts observed"),
                      h.dd.children(
                        pod.restarts === null
                          ? "Not reported"
                          : String(pod.restarts)
                      )
                    )
                  ),
                h.a
                  .class("issues-events-link")
                  .attrs({
                    "aria-label": `Show Events for ${pod.namespace}/${pod.name}`,
                    href: AppRoute.Events.href({
                      search: {
                        involved: `Pod/${pod.name}`,
                        objectNamespace: pod.namespace,
                        objectUid: pod.uid ?? undefined,
                      },
                    }),
                  })
                  .children("Events")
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
          h.children.savedViews(),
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
          h.children.savedViews(),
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
