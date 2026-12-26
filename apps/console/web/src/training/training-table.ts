import type { H } from "./training-state.ts";

export const Table = (
  h: H,
  caption: string,
  headings: readonly string[],
  rows: readonly (readonly string[])[]
) =>
  h.div
    .class("training-table")
    .attrs({ "aria-label": caption, role: "region", tabindex: "0" })
    .children(
      // ui-table: Small fixed-column comparisons that scroll inside their own named region.
      h.table.children(
        h.caption.children(caption),
        h.thead.children(
          h.tr.children(
            headings.map((heading) =>
              h.th.attrs({ scope: "col" }).children(heading)
            )
          )
        ),
        h.tbody.children(
          rows.map(([first = "", ...rest]) =>
            h.tr.key(first).children(
              h.th.attrs({ scope: "row" }).children(first),
              rest.map((value) => h.td.children(value))
            )
          )
        )
      )
    );
