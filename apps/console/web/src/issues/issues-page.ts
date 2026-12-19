import type { PodsWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";
import { PageLayout } from "@homelab/design/PageLayout";
import { Component, Command, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { IssueInspector, issueId } from "./issue-inspector.ts";
import type { IssueReason, PodIssue } from "./issues-data.ts";
import {
  emptyMessage,
  reasons,
  reasonLabels,
  reasonOf,
  issueSummaryOf,
  matchesPodIssue,
  podIssuesOf,
} from "./issues-data.ts";
import { IssuesFilters } from "./issues-filters.ts";
import { IssuesPageDef } from "./issues-page-def.ts";
import { IssuesQueries } from "./queries.ts";

import "./issues.css";

const Page = IssuesPageDef;

const ReasonCounts = Page.fragment(
  (h, issues: readonly PodIssue[], selected: IssueReason | undefined) => {
    const counts = Map.groupBy(issues, reasonOf);
    return h.div
      .class("issue-reasons")
      .attrs({ "aria-label": "Filter by reason", role: "group" })
      .children(
        ...reasons
          .filter((reason) => counts.has(reason) || selected === reason)
          .map((reason) => {
            const count = counts.get(reason)?.length ?? 0;
            return h.button
              .key(reason)
              .attrs({
                "aria-pressed": reason === selected ? "true" : "false",
                type: "button",
              })
              .on("click", {
                _tag: "SearchChanged",
                reason: reason === selected ? undefined : reason,
              })
              .children(
                h.span.children(reasonLabels[reason]),
                h.strong.children(String(count)),
                h.span
                  .class("issue-rail")
                  .attrs({ "aria-hidden": "true" })
                  .children(
                    h.span.style({
                      width: `${(100 * count) / issues.length}%`,
                    })
                  )
              );
          })
      );
  }
);

const Issues = Page.fragment(
  (h, watch: PodsWatch, route: Extract<AppRoute, { _tag: "Issues" }>) => {
    const { search } = route;
    const issues = podIssuesOf(watch.pods);
    const scoped = issues.filter((issue) =>
      matchesPodIssue(issue, {
        filter: search.filter ?? "",
        namespace: search.namespace,
        status: search.status,
      })
    );
    const visible = scoped
      .filter((issue) => !search.reason || reasonOf(issue) === search.reason)
      .toSorted(
        (a, b) =>
          reasons.indexOf(reasonOf(a)) - reasons.indexOf(reasonOf(b)) ||
          a.pod.name.localeCompare(b.pod.name) ||
          a.pod.namespace.localeCompare(b.pod.namespace)
      );
    const selected = visible.find(
      (issue) => issueId(issue) === search.selected
    );
    const namespaces = [
      ...new Set(watch.pods.map((pod) => pod.namespace)),
    ].toSorted();
    const live = watch.status === "live";
    const paused =
      watch.status === "permission-denied"
        ? "No access to instance data"
        : "Instance updates paused";
    return PageLayout(h, {
      body: h.div.class("issue-queue").children(
        search.selected && !selected
          ? h.p
              .attrs({ role: "status" })
              .children("The selected instance is no longer in this list.")
          : null,
        scoped.length ? ReasonCounts(h, scoped, search.reason) : null,
        visible.length === 0
          ? h.p
              .attrs({ role: "status" })
              .children(emptyMessage(issues.length, live))
          : h.ul
              .class("issues-list")
              .attrs({ "aria-label": "Affected instances" })
              .children(
                ...visible.map((issue) =>
                  h.li.key(issueId(issue)).children(
                    h.button
                      .class("issues-row")
                      .attrs({
                        "aria-pressed": issue === selected ? "true" : "false",
                        id: `issue-${issueId(issue)}`,
                        type: "button",
                      })
                      .on("click", {
                        _tag: "Inspect",
                        selected: issueId(issue),
                      })
                      .children(
                        h.span
                          .class("issue-name")
                          .children(
                            h.strong.children(issue.pod.name),
                            h.span.children(issue.pod.namespace)
                          ),
                        h.span.children(issueSummaryOf(issue))
                      )
                  )
                )
              ),
        h.details
          .class("issues-scope")
          .children(
            h.summary.children("About issue signals"),
            h.p.children(
              "Each instance appears once under its most specific symptom. Restart counts alone do not mean an instance is failing."
            )
          )
      ),
      layout: "inspector",
      notice: live
        ? null
        : h.p
            .class("issues-notice")
            .attrs({ role: "status" })
            .children(
              `${paused} · Last known at ${localTimestamp(watch.lastUpdatedAt)}`
            ),
      status: h.span
        .class("issue-count")
        .attrs({ role: "status" })
        .children(`${visible.length} ${live ? "affected" : "at last check"}`),
      supporting: selected ? IssueInspector(h, selected) : null,
      title: "Issues",
      toolbar: IssuesFilters(h, { namespaces, route }),
    });
  }
);

const IssuesPage = Page.make({
  init: () => ({ version: 0 }),
  update: {
    Inspect: ($, { selected }) => {
      const { route } = $.props;
      if (route._tag !== "Issues") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { selected },
          { history: "replace" }
        ).pipe(Command.asNoop)
      );
    },
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Issues") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { ...route.search, ...next, selected: undefined },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  view: (h) => {
    const reading = readStream(h.queries.pods);
    if (!reading.data?.lastUpdatedAt) {
      const denied = reading.data?.status === "permission-denied";
      return h.section
        .class("page")
        .children(
          PageHeader(h, { title: "Issues" }),
          h.children.savedViews(),
          denied || reading.state === "down"
            ? h.div
                .attrs({ role: "alert" })
                .children(
                  denied
                    ? "No access to instance data. "
                    : "Instance data is unavailable. ",
                  h.a
                    .attrs({ href: globalThis.location.href })
                    .children("Retry")
                )
            : h.p.attrs({ role: "status" }).children("Checking instances…")
        );
    }
    const watch =
      reading.state === "down"
        ? { ...reading.data, status: "reconnecting" as const }
        : reading.data;
    return h.props.route._tag === "Issues"
      ? Issues(h, watch, h.props.route)
      : h.span.children();
  },
});

export const IssuesPageLive = IssuesPage.pipe(Component.provide(IssuesQueries));
