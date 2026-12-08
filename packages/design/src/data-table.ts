import type { Html } from "effect/ui/html";
import { VirtualList } from "effect/ui/kit";
import type { PartTarget } from "effect/ui/View";

// One column of a data table: a stable key (for sorting and aria-sort)
// and a label. Cells are rendered by the page — the table owns header
// semantics, virtualization, and the empty state, not what a row means.
// The key type is the page's own column union, so the sort message it
// hands back is already typed.
export interface DataTableColumn<K extends string> {
  readonly key: K;
  readonly label: string;
}

export interface DataTableSort<K extends string> {
  readonly column: K;
  readonly dir: "asc" | "desc";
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
    readonly empty: string;
    readonly onSortColumn: (key: K) => M;
    readonly row: (
      h: Html.H<M>,
      entry: { readonly index: number; readonly row: A }
    ) => Row;
    readonly rowKey: (row: A) => string;
    readonly rows: readonly A[];
    readonly sort?: DataTableSort<K> | undefined;
  }
) =>
  // The wrap holds the table and its scroll hint side by side; the
  // hint must sit OUTSIDE the scroll container, or it would scroll
  // away with the content it describes.
  h.div.class("data-table-wrap").children(
    VirtualList(h, {
      props: {
        count: options.rows.length,
        itemSize: 44,
        overscan: 4,
      },
      view: (virtualList) =>
        virtualList.viewport(h.div.class("table-viewport")).children(
          virtualList.table(h.table.class("data-table")).children(
            h.caption.class("sr-only").children(options.caption),
            h.thead.children(
              h.tr.children(
                ...options.columns.map((column) =>
                  h.th
                    .attrs({
                      "aria-sort": sortAria(options.sort, column.key),
                    })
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
                return virtualList.item({
                  element: options.row(h, { index, row }),
                  index,
                });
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

const sortAria = (
  sort: DataTableSort<string> | undefined,
  key: string
): "ascending" | "descending" | "none" => {
  if (sort === undefined || sort.column !== key) {
    return "none";
  }
  return sort.dir === "asc" ? "ascending" : "descending";
};
