import type { Html } from "effect/ui/html";
import { VirtualList } from "effect/ui/kit";
import type { PartTarget } from "effect/ui/View";

// One column of a data table: a stable key (for sorting and aria-sort),
// a label, and how the column aligns. Numeric columns declare
// `align: "end"` so figures line up in every row and compare at a
// glance; the header follows its column, and the page marks each
// numeric cell with the same class through the Num helper below.
export interface DataTableColumn<K extends string> {
  readonly align?: "end";
  readonly key: K;
  readonly label: string;
}

export interface DataTableSort<K extends string> {
  readonly column: K;
  readonly dir: "asc" | "desc";
}

// Row height per density: comfortable is the reading default, compact
// trades the breathing room for scan density on wide inventory pages.
// Both keep single-line legibility at the small text size.
export type DataTableDensity = "comfortable" | "compact";
const ROW_HEIGHT: Record<DataTableDensity, number> = {
  comfortable: 44,
  compact: 34,
};

// A numeric cell: the td carrying the column's alignment class, so the
// figure sits under its header without the page re-deriving which
// columns are numeric.
export const Num = <M>(h: Html.H<M>, content: string) =>
  h.td.class("num").children(content);

// The row entry the page's renderer receives. `activate` is the
// message to emit when the row is clicked anywhere: the page wires it
// onto the row it builds — the click through .on, the pointer
// affordance through a data-activate attribute (styled in base.css) —
// so a row link is two lines of page code with full types, not a
// convention every page reinvents. The core deliberately does NOT
// touch the page's returned element: the kit types a built element's
// own .attr as any, and that any rides the whole view's inference
// into every mount. The keyboard path is unchanged: the primary
// cell's own anchor remains the focusable, announced link.
export interface DataTableRowEntry<A, M> {
  readonly activate: M | undefined;
  readonly index: number;
  readonly row: A;
}

// The whole-state data table every list page uses: sortable header with
// honest aria-sort, virtualized rows so any cluster size scrolls, and
// an explicit empty state — the page passes the sentence. Every
// interactive element is built from the caller's h, so the message
// type rides through the kit's own generics.
export const DataTable = <M, A, K extends string, Row extends PartTarget<"tr">>(
  h: Html.H<M>,
  options: {
    readonly caption: string;
    readonly columns: readonly DataTableColumn<K>[];
    readonly density?: DataTableDensity;
    readonly empty: string;
    readonly onRowActivate?: ((row: A) => M) | undefined;
    readonly onSortColumn: (key: K) => M;
    readonly row: (h: Html.H<M>, entry: DataTableRowEntry<A, M>) => Row;
    readonly rowKey: (row: A) => string;
    readonly rows: readonly A[];
    readonly sort?: DataTableSort<K> | undefined;
  }
) => {
  const density = options.density ?? "comfortable";
  // The wrap holds the table and its scroll hint side by side; the
  // hint must sit OUTSIDE the scroll container, or it would scroll
  // away with the content it describes. The density class carries the
  // row padding the height alone cannot express.
  return h.div
    .class(
      density === "compact"
        ? "data-table-wrap density-compact"
        : "data-table-wrap"
    )
    .children(
      VirtualList(h, {
        props: {
          count: options.rows.length,
          itemSize: ROW_HEIGHT[density],
          overscan: 4,
        },
        view: (virtualList) =>
          virtualList
            .viewport(
              // This is the table's horizontal/vertical scroll region;
              // make that region itself reachable for keyboard scrolling.
              h.div.class("table-viewport").attrs({ tabindex: "0" })
            )
            .children(
              virtualList.table(h.table.class("data-table")).children(
                h.caption.class("sr-only").children(options.caption),
                h.thead.children(
                  h.tr.children(
                    // One class call with a conditional argument — never
                    // a conditional between two different builder
                    // types, whose union collapses the view's element
                    // inference to any and rides every mount. The
                    // empty class is inert in both renderers.
                    ...options.columns.map((column) =>
                      h.th
                        .attrs({
                          "aria-sort": sortAria(options.sort, column.key),
                        })
                        .class(column.align === "end" ? "num" : "")
                        .children(
                          h.button
                            .attrs({
                              "aria-label": `Sort by ${column.label}`,
                              type: "button",
                            })
                            .class("th-sort")
                            .on("click", options.onSortColumn(column.key))
                            .children(
                              column.label,
                              options.sort?.column === column.key
                                ? h.span
                                    .attrs({ "aria-hidden": "true" })
                                    .class("sort-arrow")
                                    .children(
                                      options.sort.dir === "asc" ? "↑" : "↓"
                                    )
                                : null
                            )
                        )
                    )
                  )
                ),
                virtualList.list(h.tbody).children(
                  virtualList.items.map((index) => {
                    const row = options.rows[index];
                    if (row === undefined) {
                      return h.tr;
                    }
                    const element = options.row(h, {
                      activate: options.onRowActivate?.(row) ?? undefined,
                      index,
                      row,
                    });
                    // The page's returned element is used exactly as the
                    // page built it: the kit types a built element's own
                    // .attr as any, and marking it here would ride that
                    // any through the whole view into every mount.
                    return virtualList.item({ element, index });
                  })
                )
              ),
              options.rows.length === 0
                ? h.p
                    .attr("role", "status")
                    .class("table-empty")
                    .children(options.empty)
                : null
            ),
      }),
      // Visual only: a screen reader reads every column regardless, so
      // the hint is hidden from assistive tech and shown by CSS where
      // the table can scroll.
      h.p
        .attrs({ "aria-hidden": "true" })
        .class("table-scroll-hint")
        .children("More columns — scroll the table sideways")
    );
};

const sortAria = (
  sort: DataTableSort<string> | undefined,
  key: string
): "ascending" | "descending" | "none" => {
  if (sort === undefined || sort.column !== key) {
    return "none";
  }
  return sort.dir === "asc" ? "ascending" : "descending";
};
