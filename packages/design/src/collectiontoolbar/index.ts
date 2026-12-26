import type { Html } from "effect/ui/html";
import type { Input as Slot } from "effect/ui/View";

import { Icon } from "../icon/icon.ts";
import { SearchField } from "../textfield/index.ts";
import { FilterFinder } from "./finder.ts";

import "./collectiontoolbar.css";

export interface ActiveCollectionFilter {
  readonly id: string;
  readonly label: string;
  readonly value: string;
}

export interface CollectionToolbarOptions<M, R = never> {
  readonly active: readonly ActiveCollectionFilter[];
  readonly display?: Slot<M> | undefined;
  readonly filters?: Slot<M> | undefined;
  readonly id: string;
  readonly label: string;
  readonly onClear?: (() => M) | undefined;
  readonly onRemove: (id: string) => M;
  readonly onSearch: (value: string) => M;
  readonly savedViews?: Slot<M, R> | undefined;
  readonly search: string;
  readonly placeholder?: string | undefined;
}

export const CollectionToolbar = <M, R = never>(
  h: Html.H<M>,
  options: CollectionToolbarOptions<M, R>
) =>
  h.div
    .attrs({ "aria-label": `${options.label} controls`, role: "group" })
    .class("collection-toolbar")
    .onMount(FilterFinder({}))
    .children(
      h.div.class("collection-toolbar-main").children(
        SearchField(h, {
          hideLabel: true,
          id: options.id,
          label: options.label,
          onClear: () => options.onSearch(""),
          onUpdate: options.onSearch,
          placeholder: options.placeholder,
          value: options.search,
        }),
        options.filters === undefined
          ? null
          : h.details
              .attrs({ name: "collection-tools" })
              .class("collection-toolbar-disclosure", "filter-disclosure")
              .children(
                h.summary.children(
                  h.span.attr("aria-hidden", "true").children("+"),
                  h.span.children("Filter"),
                  options.active.length === 0
                    ? null
                    : h.span
                        .attrs({
                          "aria-label": `${options.active.length} active`,
                        })
                        .class("collection-toolbar-count")
                        .children(`${options.active.length}`)
                ),
                h.div
                  .attrs({ "aria-label": "Filter options", role: "group" })
                  .class("collection-toolbar-panel")
                  .children(
                    h.input.class("filter-finder").attrs({
                      "aria-label": "Find a filter or value",
                      placeholder: "Find a filter or value…",
                      type: "search",
                    }),
                    h.div.class("filter-hits").attrs({ "aria-live": "polite" }),
                    options.filters
                  )
              ),
        options.display,
        options.savedViews ?? null
      ),
      options.active.length === 0
        ? null
        : h.div
            .attrs({ "aria-label": "Active filters", role: "group" })
            .class("collection-toolbar-active")
            .children(
              ...options.active.map((filter) =>
                h.span
                  .key(filter.id)
                  .class("collection-filter-chip")
                  .children(
                    h.span.class("filter-property").children(filter.label),
                    h.span.class("filter-operator").children("is"),
                    h.button
                      .class("filter-edit")
                      .attrs({
                        "aria-label": `Edit filter ${filter.label} ${filter.value}`,
                        "data-edit": filter.id,
                        type: "button",
                      })
                      .children(filter.value),
                    h.button
                      .attrs({
                        "aria-label": `Remove filter ${filter.label} ${filter.value}`,
                        type: "button",
                      })
                      .on("click", options.onRemove(filter.id))
                      .children(Icon(h, { name: "x" }))
                  )
              ),
              options.onClear === undefined
                ? null
                : h.button
                    .attrs({ "aria-label": "Clear filters", type: "button" })
                    .class("collection-filter-reset")
                    .on("click", () => options.onClear?.())
                    .children("Clear")
            )
    );
