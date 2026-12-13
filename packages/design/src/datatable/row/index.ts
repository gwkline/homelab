import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ButtonVariant } from "../../button/index.ts";
import { Button } from "../../button/index.ts";
import type { CheckboxOptions } from "../../checkbox/index.ts";
import { Checkbox } from "../../checkbox/index.ts";

// Selection is the page's own set of row keys, never row positions: a
// page can sort, filter or replace its rows and the selected keys keep
// naming the same records. `rowKeys` is what the page is showing, so it
// is also the honest boundary for "all" and for the count in the bar.
export interface DataTableSelection {
  readonly rowKeys: readonly string[];
  readonly selectedKeys: readonly string[];
}

// The one tri-state the header checkbox can be in. "some" is the real
// third state, not a guess from a count: the caller's keys decide it.
export type SelectionState = "none" | "some" | "all";

export const selectedCount = (selection: DataTableSelection): number => {
  const selected = new Set(selection.selectedKeys);
  return selection.rowKeys.filter((key) => selected.has(key)).length;
};

export const selectionState = (
  selection: DataTableSelection
): SelectionState => {
  const count = selectedCount(selection);
  if (count === 0) {
    return "none";
  }
  return count === selection.rowKeys.length ? "all" : "some";
};

// A native checkbox's indeterminate property has no attribute, so the
// real third state is set on the element after it mounts. Following the
// args stream keeps it honest when a selection moves between some and
// all without replacing the element.
const SetIndeterminate = Mount.make(
  "DataTableSelectionIndeterminate",
  { args: { indeterminate: Schema.Boolean } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ indeterminate }) =>
      Effect.sync(() => {
        const input = node.querySelector("input");
        if (input instanceof HTMLInputElement) {
          input.indeterminate = indeterminate;
        }
      })
    ).pipe(Effect.as(Component.noop))
);

const stateWords = (
  state: SelectionState,
  count: number,
  total: number
): string => {
  if (state === "none") {
    return "No rows on this page are selected.";
  }
  if (state === "all") {
    return `All ${total} rows on this page are selected.`;
  }
  return `${count} of ${total} rows on this page are selected.`;
};

export interface DataTableSelectionHeaderOptions<M> {
  // The checkbox's accessible name; the state words beside it say which
  // of the three states the data is in.
  readonly label: string;
  // Absent only while a gallery renders the header as a static specimen.
  readonly onToggleAll?: ((checked: boolean) => M) | undefined;
  readonly selection: DataTableSelection;
}

// The select-all header for a page's visible rows. The core owns its
// table header for sortable columns, so selection sits in its own strip
// above the table instead of pretending to be a column.
export const DataTableSelectionHeader = <M>(
  h: Html.H<M>,
  options: DataTableSelectionHeaderOptions<M>
) => {
  const state = selectionState(options.selection);
  const count = selectedCount(options.selection);
  const total = options.selection.rowKeys.length;
  const onToggle = options.onToggleAll;
  const checkboxOptions: CheckboxOptions<M> =
    onToggle === undefined
      ? { props: { checked: state === "all", label: options.label } }
      : {
          onToggle: ({ checked }) => onToggle(checked),
          props: { checked: state === "all", label: options.label },
        };
  return h.div.class("datatable-selection-header").children(
    h.span
      .attrs({
        "data-indeterminate": state === "some" ? "" : undefined,
        "data-state": state,
      })
      .class("datatable-selection-check")
      .onMount(SetIndeterminate({ indeterminate: state === "some" }))
      .children(Checkbox(h, checkboxOptions)),
    h.span.class("sr-only").children(stateWords(state, count, total))
  );
};

export interface DataTableBulkAction<M> {
  // The action's own word; the count is appended so the button says
  // "Delete 3" rather than leaving the size of the act to an icon.
  readonly label: string;
  // Absent only while a gallery renders the bar as a static specimen.
  readonly onClick?: ((count: number) => M) | undefined;
  readonly variant?: ButtonVariant | undefined;
}

export interface DataTableBulkBarOptions<M> {
  readonly actions: readonly DataTableBulkAction<M>[];
  readonly selection: DataTableSelection;
}

// The bar appears only once something is selected, and every word it
// says is bounded by the rows the page is showing: "3 of 5 selected" is
// the filtered page, not a claim about rows the table cannot see.
export const DataTableBulkBar = <M>(
  h: Html.H<M>,
  options: DataTableBulkBarOptions<M>
) => {
  const count = selectedCount(options.selection);
  if (count === 0) {
    return null;
  }
  const total = options.selection.rowKeys.length;
  return h.div
    .attrs({ "aria-label": "Bulk actions", role: "region" })
    .class("datatable-bulk-bar")
    .children(
      h.span
        .class("datatable-bulk-count")
        .children(`${count} of ${total} selected`),
      h.div.class("datatable-bulk-actions").children(
        options.actions.map((action) =>
          Button(h, {
            label: `${action.label} ${count}`,
            onClick: action.onClick?.(count),
            size: "sm",
            variant: action.variant ?? "secondary",
          })
        )
      )
    );
};

export interface DataTableSelectionCellOptions<M> {
  // The checkbox's accessible name, naming the row it selects.
  readonly label: string;
  // Absent only while a gallery renders the cell as a static specimen.
  readonly onToggle?: ((checked: boolean) => M) | undefined;
  readonly rowKey: string;
  readonly selected: boolean;
}

// One row's selection cell. The key rides the cell as data, never the
// row's position, so a re-sorted page selects the same records. The
// cell handles its own click so that selecting a row does not also
// activate the row underneath it.
export const DataTableSelectionCell = <M>(
  h: Html.H<M>,
  options: DataTableSelectionCellOptions<M>
) => {
  const { label, onToggle, rowKey, selected } = options;
  const checkboxOptions: CheckboxOptions<M> =
    onToggle === undefined
      ? { props: { checked: selected, label } }
      : {
          onToggle: ({ checked }) => onToggle(checked),
          props: { checked: selected, label },
        };
  const cell = h.td.attrs({ "data-row-key": rowKey }).class("datatable-select");
  // The cell consumes the click so it cannot also activate the row
  // underneath it; the checkbox's own change still arrives.
  return cell
    .on("click", () => {
      // The cell owns the click; the checkbox's change is the message.
    })
    .children(Checkbox(h, checkboxOptions));
};
