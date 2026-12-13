import { Button } from "@homelab/design/Button";
import { DataTable, Num } from "@homelab/design/DataTable";
import { StatusBadge } from "@homelab/design/Status";
import type { StatusKind } from "@homelab/design/Status";
// The DataTable core's gallery entry (DS-18): the one gallery piece
// that is a component rather than a plain fragment, because the
// table's states ARE interactions — sorting by a header, activating a
// row anywhere, changing density. It dogfoods the landed primitives:
// the density control is the Button (DS-01), the row status is the
// StatusBadge (DS-07), and the figures ride the Num cell. The last
// line names the row the core's activate affordance last carried, so
// the screenshot shows the wiring worked.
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

// Every column of the demo table is sortable, so the message's
// column is exactly the table's own key union — the core's sort
// constraint and the demo's data stay one type.
const SORT_COLUMNS = Schema.Literals(["cpu", "memory", "name", "status"]);

export const DataTableCoreMessage = UiSchema.TaggedEnum({
  PressedRow: { name: Schema.String },
  PressedSort: { column: SORT_COLUMNS },
  ToggledDensity: {},
});

export const DataTableCoreGallery = Html.component({
  message: DataTableCoreMessage,
  model: Schema.Struct({
    column: SORT_COLUMNS,
    density: Schema.Literals(["compact", "comfortable"]),
    dir: Schema.Literals(["asc", "desc"]),
    last: Schema.NullOr(Schema.String),
  }),
  name: "DataTableCoreGallery",
}).make({
  init: () => ({
    column: "cpu",
    density: "comfortable",
    dir: "desc",
    last: null,
  }),
  update: {
    PressedRow: ($, { name }) => $.evolve({ last: name }),
    PressedSort: ($, { column }) =>
      $.evolve(
        $.model.column === column
          ? { dir: $.model.dir === "asc" ? "desc" : "asc" }
          : { column, dir: "asc" }
      ),
    ToggledDensity: ($) =>
      $.evolve({
        density: $.model.density === "compact" ? "comfortable" : "compact",
      }),
  },
  view: (h, model) => {
    // Sorting is the page's own concern — the core carries the sort
    // state to aria-sort, never reorders data — so this gallery derives
    // its row order here, purely, from the model.
    const rows = ROWS.toSorted((left, right) => {
      const key = model.column;
      const compared =
        key === "cpu" || key === "memory"
          ? left[key] - right[key]
          : left[key].localeCompare(right[key]);
      return model.dir === "asc" ? compared : -compared;
    });
    return h.section
      .attrs({ "aria-label": "DataTable core" })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("DataTable core")),
        h.div.class("panel-body").children(
          Button(h, {
            label:
              model.density === "compact"
                ? "Comfortable density"
                : "Compact density",
            onClick: DataTableCoreMessage.ToggledDensity(),
            size: "sm",
          }),
          DataTable(h, {
            caption: "Machines by load",
            columns: [
              { key: "name", label: "Machine" },
              { key: "status", label: "Status" },
              { align: "end", key: "cpu", label: "CPU %" },
              { align: "end", key: "memory", label: "Memory %" },
            ],
            density: model.density,
            empty: "No machines match.",
            onRowActivate: (row: DemoRow) =>
              DataTableCoreMessage.PressedRow({ name: row.name }),
            onSortColumn: (column) =>
              DataTableCoreMessage.PressedSort({ column }),
            // The row-link contract's page half, in full types: the
            // affordance attribute and the click both ride this row's
            // own builder, exactly as every page will write it.
            row: (rowH, { activate, row }) => {
              const base = rowH.tr
                .key(row.name)
                .attrs(activate === undefined ? {} : { "data-activate": "" });
              const wired =
                activate === undefined ? base : base.on("click", activate);
              return wired.children(
                rowH.td.children(row.name),
                rowH.td.children(StatusBadge(rowH, row.status)),
                Num(rowH, `${row.cpu}`),
                Num(rowH, `${row.memory}`)
              );
            },
            rowKey: (row) => row.name,
            rows,
            sort: { column: model.column, dir: model.dir },
          }),
          h.p
            .class("muted")
            .children(
              model.last === null
                ? "No row activated yet — click one, or sort by a header."
                : `Last activated row: ${model.last}`
            )
        )
      );
  },
});
