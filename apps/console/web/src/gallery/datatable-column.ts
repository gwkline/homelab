// The column control's gallery entry (DS-20): the real control over the
// real core table, with one column hidden and one moved in the model.
// The specimen is a component because the picker is interactive — its
// moves and toggles run through this model exactly as a page runs them,
// and the table beneath re-derives its columns and cells from the same
// state, so what is screenshotted is the composition, not a mock.
import { DataTable, Num } from "@homelab/design/DataTable";
import type { DataTableColumn } from "@homelab/design/DataTable";
import { DataTableColumnControl } from "@homelab/design/DataTable/Column";
import type { DataTableColumnState } from "@homelab/design/DataTable/Column";
import { StatusBadge } from "@homelab/design/Status";
import type { StatusKind } from "@homelab/design/Status";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

interface DemoRow {
  readonly cpu: number;
  readonly memory: number;
  readonly name: string;
  readonly status: StatusKind;
}

const ROWS: readonly DemoRow[] = [
  { cpu: 12, memory: 41, name: "server", status: "ok" },
  { cpu: 87, memory: 63, name: "agent-1", status: "warn" },
  { cpu: 34, memory: 78, name: "agent-2", status: "ok" },
  { cpu: 96, memory: 91, name: "build-1", status: "danger" },
  { cpu: 8, memory: 22, name: "agent-3", status: "unknown" },
];

const COLUMNS = Schema.Literals(["name", "status", "cpu", "memory"]);
type ColumnKey = typeof COLUMNS.Type;

const LABELS: Record<ColumnKey, string> = {
  cpu: "CPU %",
  memory: "Memory %",
  name: "Machine",
  status: "Status",
};

const KEY_COLUMN: ColumnKey = "name";

export const DataTableColumnGalleryMessage = UiSchema.TaggedEnum({
  MovedColumn: { direction: Schema.Literals(["up", "down"]), key: COLUMNS },
  PressedRow: { name: Schema.String },
  PressedSort: { column: COLUMNS },
  ToggledColumn: { key: COLUMNS },
});

const GalleryModel = Schema.Struct({
  hidden: Schema.Array(COLUMNS),
  last: Schema.NullOr(Schema.String),
  order: Schema.Array(COLUMNS),
  sortColumn: COLUMNS,
  sortDir: Schema.Literals(["asc", "desc"]),
});

const moved = (
  order: readonly ColumnKey[],
  key: ColumnKey,
  direction: "up" | "down"
): readonly ColumnKey[] => {
  const index = order.indexOf(key);
  const target = direction === "up" ? index - 1 : index + 1;
  const moving = order[index];
  const displaced = order[target];
  if (moving === undefined || displaced === undefined) {
    return order;
  }
  const next = [...order];
  next[index] = displaced;
  next[target] = moving;
  return next;
};

const statesOf = (
  model: typeof GalleryModel.Type
): readonly DataTableColumnState<ColumnKey>[] =>
  model.order.map((key) => ({
    key,
    label: LABELS[key],
    visible: key === KEY_COLUMN || !model.hidden.includes(key),
  }));

const columnOf = (
  state: DataTableColumnState<ColumnKey>
): DataTableColumn<ColumnKey> =>
  state.key === "cpu" || state.key === "memory"
    ? { align: "end", key: state.key, label: state.label }
    : { key: state.key, label: state.label };

const cellOf = <M>(h: Html.H<M>, row: DemoRow, key: ColumnKey) => {
  if (key === "name") {
    return h.td.children(row.name);
  }
  if (key === "status") {
    return h.td.children(StatusBadge(h, row.status));
  }
  if (key === "cpu") {
    return Num(h, `${row.cpu}`);
  }
  return Num(h, `${row.memory}`);
};

const compareRows =
  (column: ColumnKey) =>
  (left: DemoRow, right: DemoRow): number => {
    if (column === "cpu" || column === "memory") {
      return left[column] - right[column];
    }
    if (column === "name") {
      return left.name.localeCompare(right.name);
    }
    return left.status.localeCompare(right.status);
  };

export const DataTableColumnGallery = Html.component({
  message: DataTableColumnGalleryMessage,
  model: GalleryModel,
  name: "DataTableColumnGallery",
}).make({
  // One column hidden (memory) and one moved (cpu ahead of status), so
  // the specimen shows both halves of the contract without a pointer.
  init: () => ({
    hidden: ["memory"],
    last: null,
    order: ["name", "cpu", "status", "memory"],
    sortColumn: "cpu",
    sortDir: "desc",
  }),
  update: {
    MovedColumn: ($, { direction, key }) =>
      $.evolve({ order: moved($.model.order, key, direction) }),
    PressedRow: ($, { name }) => $.evolve({ last: name }),
    PressedSort: ($, { column }) =>
      $.evolve(
        $.model.sortColumn === column
          ? { sortDir: $.model.sortDir === "asc" ? "desc" : "asc" }
          : { sortColumn: column, sortDir: "asc" }
      ),
    ToggledColumn: ($, { key }) =>
      key === KEY_COLUMN
        ? $.set($.model)
        : $.evolve({
            hidden: $.model.hidden.includes(key)
              ? $.model.hidden.filter((hidden) => hidden !== key)
              : [...$.model.hidden, key],
          }),
  },
  view: (h, model) => {
    // The page derives the columns it hands the core from its own model:
    // the control never edits the table, it only reports what changed.
    const states = statesOf(model);
    const shown = states.filter((state) => state.visible);
    const rows = ROWS.toSorted(compareRows(model.sortColumn));
    const sorted = model.sortDir === "asc" ? rows : rows.toReversed();
    return h.section
      .attrs({ "aria-label": "DataTable column visibility and ordering" })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(
            h.h2
              .class("panel-title")
              .children("DataTable column visibility and ordering")
          ),
        h.div.class("panel-body").children(
          DataTableColumnControl(h, {
            columns: states,
            defaultOpen: true,
            keyColumn: KEY_COLUMN,
            onMoveColumn: (move) =>
              DataTableColumnGalleryMessage.MovedColumn(move),
            onToggleColumn: (key) =>
              DataTableColumnGalleryMessage.ToggledColumn({ key }),
            table: "gallery-datatable-column",
          }),
          DataTable(h, {
            caption: "Machines in the chosen columns",
            columns: shown.map(columnOf),
            empty: "No machines match.",
            onRowActivate: (row: DemoRow) =>
              DataTableColumnGalleryMessage.PressedRow({ name: row.name }),
            onSortColumn: (column) =>
              DataTableColumnGalleryMessage.PressedSort({ column }),
            row: (rowH, { activate, row }) => {
              const base = rowH.tr
                .key(row.name)
                .attrs(activate === undefined ? {} : { "data-activate": "" });
              const wired =
                activate === undefined ? base : base.on("click", activate);
              return wired.children(
                ...shown.map((state) => cellOf(rowH, row, state.key))
              );
            },
            rowKey: (row) => row.name,
            rows: sorted,
            sort: { column: model.sortColumn, dir: model.sortDir },
          }),
          h.p
            .class("muted")
            .children(
              model.last === null
                ? "Use Columns to show, hide or reorder; sort by a header or activate a row."
                : `Last activated row: ${model.last}`
            )
        )
      );
  },
});
