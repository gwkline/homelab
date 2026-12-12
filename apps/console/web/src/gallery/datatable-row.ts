import { DataTable, Num } from "@homelab/design/DataTable";
import {
  DataTableBulkBar,
  DataTableSelectionCell,
  DataTableSelectionHeader,
} from "@homelab/design/DataTable/Row";
// The selection gallery is interactive because selection is: the header,
// every row checkbox and the bar all run through one model, the way a
// page runs them. It composes the real core table so the screenshot
// shows selection beside the table it belongs to, not a mock table.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

interface DemoRow {
  readonly cpu: number;
  readonly name: string;
}

const ROWS: readonly DemoRow[] = [
  { cpu: 12, name: "server" },
  { cpu: 87, name: "agent-1" },
  { cpu: 34, name: "agent-2" },
  { cpu: 96, name: "build-1" },
  { cpu: 8, name: "agent-3" },
];

const ROW_KEYS = ROWS.map((row) => row.name);

const SORT_COLUMNS = Schema.Literals(["cpu", "name"]);

export const DataTableRowGalleryMessage = UiSchema.TaggedEnum({
  PressedAction: { count: Schema.Finite, label: Schema.String },
  PressedSort: { column: SORT_COLUMNS },
  ToggledAll: { checked: Schema.Boolean },
  ToggledRow: { checked: Schema.Boolean, key: Schema.String },
});

const RowGalleryModel = Schema.Struct({
  lastAction: Schema.NullOr(Schema.String),
  selected: Schema.Array(Schema.String),
  sortColumn: SORT_COLUMNS,
  sortDir: Schema.Literals(["asc", "desc"]),
});

const compareRows =
  (column: typeof SORT_COLUMNS.Type) =>
  (left: DemoRow, right: DemoRow): number =>
    column === "cpu"
      ? left.cpu - right.cpu
      : left.name.localeCompare(right.name);

const toggleAll = (
  selected: readonly string[],
  checked: boolean
): readonly string[] => {
  if (!checked) {
    return selected.filter((key) => !ROW_KEYS.includes(key));
  }
  return [...new Set([...selected, ...ROW_KEYS])];
};

const toggleRow = (
  selected: readonly string[],
  key: string,
  checked: boolean
): readonly string[] => {
  if (!checked) {
    return selected.filter((value) => value !== key);
  }
  return selected.includes(key) ? selected : [...selected, key];
};

export const DataTableRowGallery = Html.component({
  message: DataTableRowGalleryMessage,
  model: RowGalleryModel,
  name: "DataTableRowGallery",
}).make({
  init: () => ({
    lastAction: null,
    selected: ["agent-1", "build-1"],
    sortColumn: "cpu",
    sortDir: "desc",
  }),
  update: {
    PressedAction: ($, { count, label }) =>
      $.evolve({ lastAction: `${label} ${count}` }),
    PressedSort: ($, { column }) =>
      $.evolve(
        $.model.sortColumn === column
          ? { sortDir: $.model.sortDir === "asc" ? "desc" : "asc" }
          : { sortColumn: column, sortDir: "asc" }
      ),
    ToggledAll: ($, { checked }) =>
      $.evolve({ selected: toggleAll($.model.selected, checked) }),
    ToggledRow: ($, { checked, key }) =>
      $.evolve({ selected: toggleRow($.model.selected, key, checked) }),
  },
  view: (h, model) => {
    const selection = { rowKeys: ROW_KEYS, selectedKeys: model.selected };
    const rows = ROWS.toSorted(compareRows(model.sortColumn));
    const ordered = model.sortDir === "asc" ? rows : rows.toReversed();
    return h.section
      .attrs({ "aria-label": "DataTable row selection" })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(
            h.h2.class("panel-title").children("DataTable row selection")
          ),
        h.div.class("panel-body").children(
          h.p
            .class("muted")
            .children(
              "Selection is the page's set of row keys. Two of the five rows below start checked, so the header shows the real third state and the bar counts only what the table is showing."
            ),
          DataTableSelectionHeader(h, {
            label: "Select all rows on this page",
            onToggleAll: (checked) =>
              DataTableRowGalleryMessage.ToggledAll({ checked }),
            selection,
          }),
          DataTableBulkBar(h, {
            actions: [
              {
                label: "Restart",
                onClick: (count) =>
                  DataTableRowGalleryMessage.PressedAction({
                    count,
                    label: "Restart",
                  }),
                variant: "secondary",
              },
              {
                label: "Delete",
                onClick: (count) =>
                  DataTableRowGalleryMessage.PressedAction({
                    count,
                    label: "Delete",
                  }),
                variant: "danger",
              },
            ],
            selection,
          }),
          DataTable(h, {
            caption: "Machines with a selection",
            columns: [
              { key: "name", label: "Machine" },
              { align: "end", key: "cpu", label: "CPU %" },
            ],
            empty: "No machines match.",
            onSortColumn: (column) =>
              DataTableRowGalleryMessage.PressedSort({ column }),
            row: (rowH, { row }) =>
              rowH.tr.key(row.name).children(
                DataTableSelectionCell(rowH, {
                  label: `Select ${row.name}`,
                  onToggle: (checked) =>
                    DataTableRowGalleryMessage.ToggledRow({
                      checked,
                      key: row.name,
                    }),
                  rowKey: row.name,
                  selected: model.selected.includes(row.name),
                }),
                rowH.td.children(row.name),
                Num(rowH, `${row.cpu}`)
              ),
            rowKey: (row) => row.name,
            rows: ordered,
            sort: { column: model.sortColumn, dir: model.sortDir },
          }),
          h.p
            .class("muted")
            .children(
              model.lastAction === null
                ? "Toggle a row, select all, or run a bulk action."
                : `Last bulk action: ${model.lastAction}`
            )
        )
      );
  },
});
