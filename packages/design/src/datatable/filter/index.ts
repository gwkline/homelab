import type { Html } from "effect/ui/html";

import { Icon } from "../../icon/icon.ts";
import { SearchField } from "../../textfield/index.ts";

// One value a facet offers and how many rows carry it. The count is the
// caller's reading; the bar never derives it from the rows it cannot see.
export interface DataTableFacetValue {
  readonly count: number;
  readonly value: string;
}

// A column's facet: the values the page wants to offer and the words it
// uses for the column, so the bar can name an active filter the same way
// the facet group does.
export interface DataTableFacet<K extends string> {
  readonly column: K;
  readonly label: string;
  readonly values: readonly DataTableFacetValue[];
}

// One active filter, named by column key and value. The page owns the
// list; the bar only renders and toggles it.
export interface DataTableFilter<K extends string> {
  readonly column: K;
  readonly value: string;
}

export interface DataTableFilterBarOptions<M, K extends string> {
  readonly active: readonly DataTableFilter<K>[];
  readonly facets: readonly DataTableFacet<K>[];
  // The search field's id, its label's `for`, and the facet group's id
  // prefix: one caller-owned base keeps a page's bars unique.
  readonly id: string;
  readonly onSearch: (value: string) => M;
  readonly onToggleFacet: (filter: DataTableFilter<K>) => M;
  readonly placeholder?: string | undefined;
  readonly search: string;
  readonly searchLabel: string;
}

const keyOf = (filter: DataTableFilter<string>): string =>
  `${filter.column}\u0000${filter.value}`;

const labelOf = <K extends string>(
  facets: readonly DataTableFacet<K>[],
  column: K
): string => facets.find((facet) => facet.column === column)?.label ?? column;

// The filter bar above a DataTable: a search field and per-column
// facets, with the active set spelled back as removable chips. It never
// filters the rows — the page does, from the messages this emits — so the
// bar is the table's filter-state presenter, not a data query.
export const DataTableFilterBar = <M, K extends string>(
  h: Html.H<M>,
  options: DataTableFilterBarOptions<M, K>
) => {
  const activeKeys = new Set(options.active.map((filter) => keyOf(filter)));
  return h.div.class("datatable-filter").children(
    h.div.class("filter-search").children(
      SearchField(h, {
        id: options.id,
        label: options.searchLabel,
        onClear: () => options.onSearch(""),
        onUpdate: (value) => options.onSearch(value),
        placeholder: options.placeholder,
        value: options.search,
      })
    ),
    options.active.length === 0
      ? null
      : h.div
          .attrs({ "aria-label": "Active filters", role: "group" })
          .class("filter-active")
          .children(
            options.active.map((filter) => {
              const label = labelOf(options.facets, filter.column);
              return h.span.class("filter-active-chip").children(
                h.span
                  .class("filter-active-word")
                  .children(`${label}: ${filter.value}`),
                h.button
                  .attrs({
                    "aria-label": `Remove filter ${label} ${filter.value}`,
                    type: "button",
                  })
                  .class("filter-chip-remove")
                  .on("click", options.onToggleFacet(filter))
                  .children(Icon(h, { name: "x" }))
              );
            })
          ),
    h.div
      .attrs({ "aria-label": "Facets", role: "group" })
      .class("filter-facets")
      .children(
        options.facets.map((facet) => {
          const labelId = `${options.id}-facet-${facet.column}`;
          return h.div
            .attrs({ "aria-labelledby": labelId, role: "group" })
            .class("filter-facet")
            .children(
              h.span
                .attrs({ id: labelId })
                .class("filter-facet-label")
                .children(facet.label),
              h.div.class("filter-facet-values").children(
                facet.values.map((entry) => {
                  const active = activeKeys.has(
                    keyOf({ column: facet.column, value: entry.value })
                  );
                  return h.button
                    .attrs({
                      "aria-pressed": active ? "true" : "false",
                      type: "button",
                    })
                    .class("facet-chip")
                    .on(
                      "click",
                      options.onToggleFacet({
                        column: facet.column,
                        value: entry.value,
                      })
                    )
                    .children(
                      entry.value,
                      h.span.class("facet-count").children(`${entry.count}`)
                    );
                })
              )
            );
        })
      )
  );
};
