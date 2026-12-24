import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import "./narrow.css";

import { Num } from "../core/table.ts";

// A table cannot shrink below its columns without cutting them off, so
// a narrow viewport turns each row into a card instead. The PAGE owns
// that decision — it is the only side that sees the viewport — and
// hands the primitive its `mode` and the columns' priorities as data.
// Nothing here measures the screen.
export const dataTableNarrowModes = ["table", "cards"] as const;
export type DataTableNarrowMode = (typeof dataTableNarrowModes)[number];

// One column: the text a cell shows, how it aligns, and the caller's
// priority. A lower number is more important, so the card can order
// its fields without the primitive guessing. The table keeps the
// caller's array order; the card uses the priority order.
export interface DataTableNarrowColumn<K extends string, A> {
  readonly align?: "end";
  readonly cell: (row: A) => string;
  readonly key: K;
  readonly label: string;
  readonly priority: number;
}

export interface DataTableNarrowOptions<M, A, K extends string> {
  readonly caption: string;
  // Cards can supplement the plain table value with an accessible meter.
  readonly cardValue?: (row: A, key: K) => Input<M> | undefined;
  readonly tableValue?: (row: A, key: K) => Input<M> | undefined;
  readonly columns: readonly DataTableNarrowColumn<K, A>[];
  readonly empty: string;
  readonly mode: DataTableNarrowMode;
  readonly onRowActivate?: ((row: A) => M) | undefined;
  readonly rowHref?: ((row: A) => string) | undefined;
  readonly rowKey: (row: A) => string;
  readonly rows: readonly A[];
  readonly rowDisclosure?:
    | ((
        row: A
      ) => readonly { readonly label: string; readonly value: string }[])
    | undefined;
  // How many priority-ordered fields a card shows in full, the title
  // included. The rest are named in the "more fields" line, so the
  // card never drops data the reader cannot find. The caller supplies
  // the count because only it knows what fits; omitting it shows every
  // field, which is the honest default when there is room.
  readonly visibleFields?: number | undefined;
}

// The row affordance is one behaviour in both modes: the activate
// attribute carries the pointer cursor and the click sends the page's
// message. Each mode builds its own element, so the message type rides
// the builder here instead of an edit to an element the caller
// returned.
const cardElement = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>,
  row: A,
  activate: M | undefined
) => {
  const base = h.li.key(options.rowKey(row)).class("data-table-card");
  return activate === undefined
    ? base
    : base.attrs({ "data-activate": "" }).on("click", activate);
};

const cardField = <M, A, K extends string>(
  h: Html.H<M>,
  column: DataTableNarrowColumn<K, A>,
  row: A,
  render: DataTableNarrowOptions<M, A, K>["cardValue"]
) => {
  const value = render?.(row, column.key) ?? column.cell(row);
  return h.div
    .class("data-table-card-field")
    .children(
      h.dt.children(column.label),
      column.align === "end"
        ? h.dd.class("num").children(value)
        : h.dd.children(value)
    );
};

const card = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>,
  row: A,
  shown: readonly DataTableNarrowColumn<K, A>[],
  hidden: readonly DataTableNarrowColumn<K, A>[]
) => {
  const [title, ...rest] = shown;
  const wired = cardElement(h, options, row, options.onRowActivate?.(row));
  return wired.children(
    title === undefined
      ? null
      : h.h3
          .class("data-table-card-title")
          .children(
            options.rowHref === undefined
              ? (options.cardValue?.(row, title.key) ?? title.cell(row))
              : h.a.attr("href", options.rowHref(row)).children(title.cell(row))
          ),
    rest.length === 0
      ? null
      : h.dl
          .class("data-table-card-fields")
          .children(
            ...rest.map((column) =>
              cardField(h, column, row, options.cardValue)
            )
          ),
    hidden.length === 0
      ? null
      : h.p
          .class("data-table-card-more")
          .children(
            `More fields: ${hidden
              .map((column) => `${column.label} ${column.cell(row)}`)
              .join(", ")}`
          ),
    options.rowDisclosure === undefined
      ? null
      : h.details
          .class("data-table-card-disclosure")
          .children(
            h.summary.children("Details"),
            h.dl.children(
              ...options
                .rowDisclosure(row)
                .map(({ label, value }) =>
                  h.div.children(h.dt.children(label), h.dd.children(value))
                )
            )
          )
  );
};

const cardsView = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>
) => {
  if (options.rows.length === 0) {
    return h.p
      .attr("role", "status")
      .class("table-empty")
      .children(options.empty);
  }
  const ordered = options.columns.toSorted(
    (left, right) => left.priority - right.priority
  );
  const shownCount = options.visibleFields ?? ordered.length;
  const shown = ordered.slice(0, shownCount);
  const hidden = ordered.slice(shown.length);
  return h.ul
    .class("data-table-cards")
    .attrs({ "aria-label": options.caption })
    .children(
      ...options.rows.map((row) => card(h, options, row, shown, hidden))
    );
};

const tableRow = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>,
  row: A,
  activate: M | undefined
) => {
  const base = h.tr.key(options.rowKey(row));
  const wired =
    activate === undefined
      ? base
      : base.attrs({ "data-activate": "" }).on("click", activate);
  return wired.children(
    ...options.columns.map((column, index) => {
      if (index === 0 && options.rowHref !== undefined) {
        return h.td.children(
          h.a.attr("href", options.rowHref(row)).children(column.cell(row))
        );
      }
      return column.align === "end"
        ? Num(h, column.cell(row))
        : h.td.children(
            options.tableValue?.(row, column.key) ?? column.cell(row)
          );
    })
  );
};

const tableView = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>
) =>
  h.div
    .class("table-viewport", "data-table-narrow-table")
    .attrs({ tabindex: "0" })
    .children(
      h.table
        .class("data-table")
        .children(
          h.caption.class("sr-only").children(options.caption),
          h.thead.children(
            h.tr.children(
              ...options.columns.map((column) =>
                h.th
                  .class(column.align === "end" ? "num" : "")
                  .children(column.label)
              )
            )
          ),
          h.tbody.children(
            ...options.rows.map((row) =>
              tableRow(h, options, row, options.onRowActivate?.(row))
            )
          )
        ),
      options.rows.length === 0
        ? h.p
            .attr("role", "status")
            .class("table-empty")
            .children(options.empty)
        : null
    );

// The mode is a rendering switch, not a media query: the page decides
// from its own viewport knowledge and passes the answer. One root
// element holds either view, so the caller always gets a wrapper to
// place, never a builder union.
export const DataTableNarrow = <M, A, K extends string>(
  h: Html.H<M>,
  options: DataTableNarrowOptions<M, A, K>
) =>
  h.div
    .class("data-table-narrow", `data-table-narrow-${options.mode}`)
    .children(
      options.mode === "cards" ? cardsView(h, options) : tableView(h, options)
    );
