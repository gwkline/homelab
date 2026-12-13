import type { Html } from "effect/ui/html";

// A skeleton says "content of this shape is loading", never what it is:
// the shapes are decorative and every one is hidden from assistive
// technology. The container carries the caller's words instead, so the
// loading state is announced once, by the region, and never painted by
// the placeholders.

export interface SkeletonLabel {
  readonly label: string;
}

export interface SkeletonTextOptions extends SkeletonLabel {
  readonly lines?: number;
}

export interface SkeletonRowsOptions extends SkeletonLabel {
  readonly columns?: number;
  readonly rows?: number;
}

const DEFAULT_LINES = 3;
const DEFAULT_ROWS = 4;
const DEFAULT_COLUMNS = 4;

// One busy region per shape: the label is the caller's phrase ("Loading
// machines"), and role="status" makes the announcement a live region.
const Container = <M>(h: Html.H<M>, label: string, variant: string) =>
  h.div
    .attrs({
      "aria-busy": "true",
      "aria-label": label,
      role: "status",
    })
    .class("skeleton", `skeleton-${variant}`);

const Line = <M>(h: Html.H<M>, short: boolean) =>
  h.div
    .attrs({ "aria-hidden": "true", "data-skeleton": "line" })
    .class("skeleton-shape", "skeleton-line", short && "skeleton-line-short");

// Paragraph text: a stack of line-shaped bars with a short last line,
// the way a paragraph ends.
export const SkeletonText = <M>(h: Html.H<M>, options: SkeletonTextOptions) => {
  const lines = options.lines ?? DEFAULT_LINES;
  return Container(h, options.label, "text").children(
    ...Array.from({ length: lines }, (_, index) => Line(h, index === lines - 1))
  );
};

const Cell = <M>(h: Html.H<M>) =>
  h.span
    .attrs({ "aria-hidden": "true", "data-skeleton": "cell" })
    .class("skeleton-cell");

// A table row repeats the same row shape, so the placeholder reads as a
// dense list rather than a paragraph.
const Row = <M>(h: Html.H<M>, columns: number) =>
  h.div
    .attrs({ "aria-hidden": "true", "data-skeleton": "row" })
    .class("skeleton-shape", "skeleton-row")
    .children(...Array.from({ length: columns }, () => Cell(h)));

export const SkeletonRows = <M>(h: Html.H<M>, options: SkeletonRowsOptions) => {
  const rows = options.rows ?? DEFAULT_ROWS;
  const columns = options.columns ?? DEFAULT_COLUMNS;
  return Container(h, options.label, "rows").children(
    ...Array.from({ length: rows }, () => Row(h, columns))
  );
};

// The chart block stands in for the plot area, not its axis labels.
export const SkeletonChart = <M>(h: Html.H<M>, options: SkeletonLabel) =>
  Container(h, options.label, "chart").children(
    h.div
      .attrs({ "aria-hidden": "true", "data-skeleton": "chart" })
      .class("skeleton-shape", "skeleton-chart")
  );
