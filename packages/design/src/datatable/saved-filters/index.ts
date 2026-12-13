import type { Html } from "effect/ui/html";

// The list owns filter meaning and persistence; this shared bar provides
// the named-filter controls with consistent labels and button treatment.
import { Button } from "../../button/index.ts";
import { TextField } from "../../textfield/index.ts";

import "./saved-filters.css";

export interface SavedFilterOption {
  readonly name: string;
  readonly value: string;
}

export interface SavedFiltersOptions<M> {
  readonly feedback?: string | undefined;
  readonly name: string;
  readonly onName: (value: string) => M;
  readonly onOpen: M;
  readonly onRemove: M;
  readonly onRename: M;
  readonly onSave: M;
  readonly onSelected: (value: string) => M;
  readonly options: readonly SavedFilterOption[];
  readonly selected: string;
}

export const SavedFilters = <M>(
  h: Html.H<M>,
  options: SavedFiltersOptions<M>
) =>
  h.div
    .attrs({ "aria-label": "Saved filters", role: "group" })
    .class("saved-filters")
    .children(
      TextField(h, {
        id: "saved-filter-name",
        label: "Saved filter name",
        onUpdate: options.onName,
        placeholder: "Name this filter",
        value: options.name,
      }),
      h.label.class("saved-filter-select").children(
        h.span.children("Saved filters"),
        h.select
          .attrs({ "aria-label": "Choose saved filter" })
          .value(options.selected)
          .on("change", ({ value }) => options.onSelected(value))
          .children(
            h.option.attrs({ value: "" }).children("Choose a saved filter"),
            ...options.options.map((item) =>
              h.option.attrs({ value: item.value }).children(item.name)
            )
          )
      ),
      h.div.class("saved-filter-actions").children(
        Button(h, { label: "Save filter", onClick: options.onSave }),
        Button(h, {
          disabled: options.selected === "",
          label: "Open filter",
          onClick: options.onOpen,
        }),
        Button(h, {
          disabled: options.selected === "",
          label: "Rename filter",
          onClick: options.onRename,
        }),
        Button(h, {
          disabled: options.selected === "",
          label: "Remove filter",
          onClick: options.onRemove,
          variant: "danger",
        })
      ),
      options.feedback === undefined || options.feedback === ""
        ? null
        : h.p
            .attrs({ "aria-live": "polite", role: "status" })
            .class("saved-filter-feedback")
            .children(options.feedback)
    );
