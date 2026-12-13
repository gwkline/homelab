// The range is plain text inside a polite status, so screen readers hear
// both an empty result and the visible slice when a list changes page.
import type { Html } from "effect/ui/html";

export interface ResultSummaryOptions {
  readonly end: number;
  readonly itemLabel: string;
  readonly start: number;
  readonly total: number;
}

export const ResultSummary = <M>(h: Html.H<M>, options: ResultSummaryOptions) =>
  h.p
    .class("result-summary")
    .attrs({ "aria-live": "polite", role: "status" })
    .children(
      options.total === 0
        ? `0 ${options.itemLabel}`
        : `Showing ${options.start}–${options.end} of ${options.total} ${options.itemLabel}`
    );
