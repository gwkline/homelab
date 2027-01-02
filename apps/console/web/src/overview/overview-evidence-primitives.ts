import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import type { OverviewIncidents } from "./overview-incidents.ts";

export const checkedAt = <M>(h: Html.H<M>, at: string | null) =>
  at === null
    ? "Not recorded"
    : h.time.attr("datetime", at).children(localTimestamp(at));

export const storageLink = <M>(h: Html.H<M>) =>
  h.a.attr("href", AppRoute.Storage.href()).children("View Storage");

export const panel = <M>(h: Html.H<M>, id: string) =>
  h.section
    .class("overview-panel", "overview-evidence-panel")
    .attrs({ "aria-labelledby": id });

export const statusCopy = {
  denied: "No access",
  live: "Live",
  paused: "Updates paused",
  stale: "Out of date",
  unavailable: "Unavailable",
  unconfirmed: "Not confirmed live",
  waiting: "Waiting for updates",
} as const;

export const evidenceNotice = <M>(
  h: Html.H<M>,
  view: OverviewIncidents,
  id: string
) => {
  const source = view.freshness.find(
    (entry) => entry.id === id || entry.id === "overview"
  );
  return !source || source.state === "live"
    ? null
    : h.p
        .class("evidence-muted")
        .children(
          statusCopy[source.state],
          source.lastGoodAt &&
            (source.state === "unconfirmed"
              ? " · Showing the latest data received"
              : " · Showing last known evidence")
        );
};
