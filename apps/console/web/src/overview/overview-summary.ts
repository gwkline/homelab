import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { encodeWorkloadsSearch } from "../workloads/workloads-search.ts";
import type { automationCoverage, Finding } from "./overview-health.ts";

export type SourceState =
  | "denied"
  | "live"
  | "paused"
  | "unavailable"
  | "unconfirmed"
  | "waiting";

export interface Source {
  readonly label: "Apps" | "Automations" | "Machines";
  readonly state: SourceState;
  readonly findings: readonly Finding[];
  // Null until the source has reported anything.
  readonly total: number | null;
  readonly listHref: string;
  readonly automation?: ReturnType<typeof automationCoverage>;
}

const gapCopy: Record<Exclude<SourceState, "live">, string> = {
  denied: "No access",
  paused: "Updates paused · last known",
  unavailable: "Updates unavailable",
  unconfirmed: "Not confirmed live",
  waiting: "Waiting for updates",
};

const unit = {
  Apps: "OK",
  Automations: "latest OK",
  Machines: "ready",
} as const;

const emptyValue = {
  Apps: "None running",
  Automations: "No runs observed",
  Machines: "None observed",
} as const;

const scheduleDetail = (unobserved: number | null) => {
  if (unobserved === null) {
    return "Schedule coverage unavailable";
  }
  if (!unobserved) {
    return null;
  }
  return `${unobserved} ${unobserved === 1 ? "schedule" : "schedules"} without observed runs`;
};

const tile = <M>(h: Html.H<M>, source: Source) => {
  const { automation, findings, label, listHref, state, total } = source;
  const [first] = findings;
  const shown =
    state === "live" || state === "paused" || state === "unconfirmed"
      ? total
      : null;
  let value = "—";
  if (shown !== null) {
    value = shown
      ? `${automation?.outcomes.Succeeded ?? shown - findings.length} of ${shown} ${unit[label]}`
      : emptyValue[label];
  }
  let detail = "";
  if (state !== "live") {
    detail = gapCopy[state];
  } else if (first) {
    detail =
      findings.length === 1
        ? `${first.name} · ${first.detail}`
        : `${findings.length} to check · ${first.name}`;
  } else if (automation) {
    const { outcomes, recovered, unobserved } = automation;
    detail = [
      outcomes.Running ? `${outcomes.Running} running` : null,
      scheduleDetail(unobserved),
      recovered
        ? `${recovered} recovered ${recovered === 1 ? "failure" : "failures"}`
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return h.li.key(label).children(
    h.a
      .class("summary-tile")
      .attrs({
        "data-attention": String(
          state === "live" && findings.some((item) => !item.unknown)
        ),
        href: listHref,
      })
      .children(
        h.span.class("summary-label").children(label),
        h.strong.class("summary-value").children(value),
        h.span.class("summary-detail").attrs({ title: detail }).children(detail)
      )
  );
};

export const summaryPanel = <M>(h: Html.H<M>, sources: readonly Source[]) =>
  h.ul
    .class("overview-summary")
    .attrs({ "aria-label": "Status summary" })
    .children(...sources.map((source) => tile(h, source)));

export const listHrefs = {
  Apps: (findings: readonly Finding[]) =>
    AppRoute.Workloads.href({
      params: { "*": "" },
      // The tile checks every deployment, so infrastructure ones must show.
      search: findings.length
        ? { state: encodeWorkloadsSearch({ attention: "only", infra: "all" }) }
        : {},
    }),
  // One outcome filter cannot hold both kinds, so a mix opens every run.
  Automations: (findings: readonly Finding[]) => {
    const unknown = findings.filter((item) => item.unknown).length;
    if (!findings.length || (unknown && unknown < findings.length)) {
      return AppRoute.Jobs.href({});
    }
    return AppRoute.Jobs.href({
      search: { status: unknown ? "unknown" : "failed" },
    });
  },
  Machines: (findings: readonly Finding[]) =>
    AppRoute.Machines.href(
      findings.length ? { search: { readiness: "not-ready" } } : {}
    ),
};
