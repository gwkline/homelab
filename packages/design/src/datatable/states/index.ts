import { SkeletonRows } from "@homelab/design/Skeleton";
import type { SkeletonRowsOptions } from "@homelab/design/Skeleton";
import type { Html } from "effect/ui/html";

// The four states a data table's source can be in, as one vocabulary
// the whole console shares: `live` says nothing (a healthy table needs
// no banner), `loading` has no data yet and shows the shape it waits
// for, `error` has no data and says why, and `stale` still HAS data —
// the last good readings stay on screen and the banner says how old
// they are. Stale is not error: hiding usable data because its feed
// hiccuped would be the worse lie.
export const tableStates = ["live", "loading", "error", "stale"] as const;
export type TableStateKind = (typeof tableStates)[number];

export interface TableState {
  readonly kind: TableStateKind;
  // The error sentence, required when the kind is error: a table that
  // failed to load says why in the caller's own words.
  readonly reason?: string | undefined;
  // The staleness sentence, required when the kind is stale: how old
  // the readings on screen are, in the caller's own words.
  readonly since?: string | undefined;
}

// The skeleton's shape mirrors the table it stands in for: the caller
// passes the same label they would caption the table with, and the
// column count the table will show.
export interface DataTableStatesOptions {
  // The skeleton's shape while the source has not answered: the
  // caption the table would carry and the columns it will show.
  readonly loading?: SkeletonRowsOptions | undefined;
  readonly state: TableState;
}

// The states layer over any table the caller renders: it does not wrap
// the core's options — the page keeps its own table call — it renders
// what belongs AROUND the table for the source's state. The page composes:
// live renders nothing here, loading renders the skeleton, error
// renders the sentence, stale renders the banner — and in every case
// except loading and error the table below stays the caller's.
export const TableStates = <M>(
  h: Html.H<M>,
  options: DataTableStatesOptions
) => {
  const { kind } = options.state;
  if (kind === "live") {
    return null;
  }
  if (kind === "loading") {
    // The skeleton's shape is the caller's hint or the plain default,
    // with only the defined keys carried: exactOptionalPropertyTypes
    // refuses an explicit undefined where a property is absent, and
    // a destructured hint keeps the reads destructured.
    const { columns, label, rows } = options.loading ?? {};
    const shape: SkeletonRowsOptions = {
      label: label ?? "Loading rows",
      ...(columns === undefined ? {} : { columns }),
      ...(rows === undefined ? {} : { rows }),
    };
    return SkeletonRows(h, shape);
  }
  if (kind === "error") {
    // The failure is announced, not painted: an alert role says it
    // happened, and the words say why, in the caller's own sentence.
    return h.p
      .attr("role", "alert")
      .class("table-state table-state-error")
      .children(options.state.reason ?? "The source could not be read.");
  }
  // Stale: the banner says how old the readings are; the data itself
  // stays on screen below, because it is still the truth as of when
  // the source last answered.
  return h.p
    .attr("role", "status")
    .class("table-state table-state-stale")
    .children(
      options.state.since === undefined
        ? "Showing the last good readings — the source has not answered since."
        : `Showing the last good readings — ${options.state.since}.`
    );
};
