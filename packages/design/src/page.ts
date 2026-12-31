import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

// The envelope's status, as the api package defines it. Declared here
// as its shape so the design package stays independent of the api.
type WatchStatus =
  | "live"
  | "reconnecting"
  | "unconfirmed"
  | "permission-denied";

// A page title row with an optional actions slot.
export const PageHeader = <M>(
  h: Html.H<M>,
  options: { readonly title: string; readonly actions?: Input<M> }
) =>
  h.header
    .class("page-header")
    .children(
      h.h1.class("page-title").children(options.title),
      options.actions
    );

// Says why the data is the way it is: the watch status and how old the
// last event was. "since" belongs to the degraded states — a live watch
// does not need a duration, and at boot the two timestamps would only
// echo each other.
export const Freshness = <M>(
  h: Html.H<M>,
  watch: {
    readonly lastUpdatedAt: string | null;
    readonly since: string | null;
    readonly status: WatchStatus;
  }
) =>
  h.p.class("freshness").children(
    h.span
      .attrs({ "data-status": statusData(watch.status) })
      .class("status")
      .children(
        h.span.class("status-dot").attrs({ "aria-hidden": "true" }),
        statusWord(watch.status)
      ),
    h.span.children(
      watch.lastUpdatedAt === null
        ? "no data yet"
        : `data as of ${clockOf(watch.lastUpdatedAt)}`
    ),
    watch.status === "live" || watch.since === null
      ? null
      : h.span.children(`since ${clockOf(watch.since)}`)
  );

const statusWord = (status: WatchStatus): string => {
  if (status === "unconfirmed") {
    return "not confirmed live";
  }
  if (status === "live") {
    return "live";
  }
  if (status === "reconnecting") {
    return "reconnecting";
  }
  return "permission denied";
};

const statusData = (status: WatchStatus): string => {
  if (status === "unconfirmed") {
    return "info";
  }
  if (status === "live") {
    return "ok";
  }
  if (status === "reconnecting") {
    return "warn";
  }
  return "danger";
};

const clockOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
