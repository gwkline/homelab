import type { CredentialSync } from "@homelab/api/external-secrets";
import type { PodsWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";
import { PageLayout } from "@homelab/design/PageLayout";
import { Component, Command, Router } from "effect/ui";

import {
  controllerSummaryOf,
  credentialIncidentOf,
  credentialSyncId,
  readCredentialSync,
} from "../credentials/credential-sync.ts";
import type { Reading } from "../data/reading.ts";
import { readStream } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { CredentialInspector, CredentialRow } from "./credential-issue.ts";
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
                h.strong.children(String(count))
              );
          })
      );
  }
);

const InstanceList = Page.fragment(
  (h, visible: readonly PodIssue[], selected: PodIssue | undefined) =>
    visible.length === 0
      ? null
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
          )
);

const visibleIssues = (
  issues: readonly PodIssue[],
  search: Extract<AppRoute, { _tag: "Issues" }>["search"]
) => {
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
  return { scoped, visible };
};

// What to say in place of the instance list before any instance is observed.
const unobserved = (reading: Reading<PodsWatch>) => {
  const denied = reading.data?.status === "permission-denied";
  return { denied, down: denied || reading.state === "down" };
};

const Unobserved = Page.fragment((h, reading: Reading<PodsWatch>) => {
  const { denied, down } = unobserved(reading);
  return down
    ? h.div
        .attrs({ role: "alert" })
        .children(
          denied
            ? "No access to instance data. "
            : "Instance data is unavailable. ",
          h.a.attrs({ href: globalThis.location.href }).children("Retry")
        )
    : h.p.attrs({ role: "status" }).children("Checking instances…");
});

const InstanceNotice = Page.fragment((h, watch: PodsWatch, live: boolean) => {
  if (live || !watch.lastUpdatedAt) {
    return null;
  }
  let gap = "Instance updates paused";
  if (watch.status === "permission-denied") {
    gap = "No access to instance data";
  } else if (watch.status === "unconfirmed") {
    gap = "Instance data is not confirmed live";
  }
  return h.p
    .class("issues-notice")
    .attrs({ role: "status" })
    .children(
      `${gap} · ${watch.status === "unconfirmed" ? "Updated" : "Last known"} at ${localTimestamp(watch.lastUpdatedAt)}`
    );
});

// A transport failure keeps the last instances but they are no longer live.
const observationOf = (reading: Reading<PodsWatch>) => {
  const observed = reading.data?.lastUpdatedAt ? reading.data : null;
  const watch: PodsWatch = observed ?? {
    lastUpdatedAt: null,
    pods: [],
    since: null,
    status: "reconnecting" as const,
  };
  return {
    live: watch.status === "live" && reading.state !== "down",
    observed,
    watch,
  };
};

const Issues = Page.fragment(
  (
    h,
    reading: Reading<PodsWatch>,
    credentials: Reading<CredentialSync>,
    controller: ReturnType<typeof controllerSummaryOf>,
    route: Extract<AppRoute, { _tag: "Issues" }>
  ) => {
    const { live, observed, watch } = observationOf(reading);
    const { search } = route;
    const issues = podIssuesOf(watch.pods);
    const { scoped, visible } = visibleIssues(issues, search);
    const selected = visible.find(
      (issue) => issueId(issue) === search.selected
    );
    const namespaces = [
      ...new Set(watch.pods.map((pod) => pod.namespace)),
    ].toSorted();
    const credentialSelected = search.selected === credentialSyncId;
    const credential = credentialSelected
      ? credentialIncidentOf(credentials)
      : null;
    return PageLayout(h, {
      body: h.div
        .class("issue-queue")
        .children(
          CredentialRow(h, credentials, credentialSelected),
          search.selected && !selected && !credentialSelected
            ? h.p
                .attrs({ role: "status" })
                .children("The selected instance is no longer in this list.")
            : null,
          scoped.length ? ReasonCounts(h, scoped, search.reason) : null,
          observed === null ? Unobserved(h, reading) : null,
          observed && !visible.length
            ? h.p
                .attrs({ role: "status" })
                .children(emptyMessage(issues.length, live))
            : null,
          InstanceList(h, visible, selected)
        ),
      layout: "inspector",
      notice: InstanceNotice(h, watch, live),
      status:
        observed === null
          ? null
          : h.span
              .class("issue-count")
              .attrs({ role: "status" })
              .children(
                `${visible.length} ${live ? "affected" : "at last check"}`
              ),
      supporting: credential
        ? CredentialInspector(h, credential, controller)
        : selected && IssueInspector(h, selected),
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
    const credentials = readCredentialSync(h.queries.credentials);
    // Instance data is not a precondition for reporting a credential incident.
    if (!reading.data?.lastUpdatedAt && !credentialIncidentOf(credentials)) {
      return h.section
        .class("page")
        .children(
          PageHeader(h, { title: "Issues" }),
          h.children.savedViews(),
          CredentialRow(h, credentials, false),
          Unobserved(h, reading)
        );
    }
    const workloads = readStream(h.queries.workloads);
    const controller = controllerSummaryOf(
      workloads.state !== "down" && workloads.data?.deploymentStatus === "live"
        ? workloads.data.deployments
        : null
    );
    return h.props.route._tag === "Issues"
      ? Issues(h, reading, credentials, controller, h.props.route)
      : h.span.children();
  },
});

export const IssuesPageLive = IssuesPage.pipe(Component.provide(IssuesQueries));
