// The DataTable filter bar's gallery entry (DS-19): the real bar over the
// real core table, with a typed search, two active facets and the status
// facet group the page would supply. It is a component rather than a plain
// fragment because the specimen is interactive — the bar's messages and
// the table's sort both run through this model, the way a page runs them.
import { DataTable, Num } from "@homelab/design/DataTable";
import { DataTableFilterBar } from "@homelab/design/DataTable/Filter";
import type {
  DataTableFacet,
  DataTableFilter,
} from "@homelab/design/DataTable/Filter";
import { StatusBadge } from "@homelab/design/Status";
import type { StatusKind } from "@homelab/design/Status";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

interface DemoRow {
  readonly cpu: number;
  readonly name: string;
  readonly status: StatusKind;
}

const ROWS: readonly DemoRow[] = [
  { cpu: 12, name: "server", status: "ok" },
  { cpu: 87, name: "agent-1", status: "warn" },
  { cpu: 34, name: "agent-2", status: "ok" },
  { cpu: 96, name: "build-1", status: "danger" },
  { cpu: 8, name: "agent-3", status: "unknown" },
];

// The facet counts are the page's readings, handed to the bar as data —
// the gallery is the caller here, so it states them the way a page would.
const STATUS_FACETS: readonly DataTableFacet<"status">[] = [
  {
    column: "status",
    label: "Status",
    values: [
      { count: 2, value: "ok" },
      { count: 1, value: "warn" },
      { count: 1, value: "danger" },
      { count: 1, value: "unknown" },
    ],
  },
];

const TABLE_COLUMNS = Schema.Literals(["name", "status", "cpu"]);
type TableColumn = typeof TABLE_COLUMNS.Type;

export const DataTableFilterGalleryMessage = UiSchema.TaggedEnum({
  ChangedSearch: { value: Schema.String },
  PressedRow: { name: Schema.String },
  PressedSort: { column: TABLE_COLUMNS },
  ToggledFacet: { column: Schema.Literals(["status"]), value: Schema.String },
});

const FilterGalleryModel = Schema.Struct({
  active: Schema.Array(
    Schema.Struct({ column: Schema.Literals(["status"]), value: Schema.String })
  ),
  last: Schema.NullOr(Schema.String),
  search: Schema.String,
  sortColumn: TABLE_COLUMNS,
  sortDir: Schema.Literals(["asc", "desc"]),
});

const compareRows =
  (column: TableColumn) =>
  (left: DemoRow, right: DemoRow): number => {
    if (column === "cpu") {
      return left.cpu - right.cpu;
    }
    if (column === "name") {
      return left.name.localeCompare(right.name);
    }
    return left.status.localeCompare(right.status);
  };

export const DataTableFilterGallery = Html.component({
  message: DataTableFilterGalleryMessage,
  model: FilterGalleryModel,
  name: "DataTableFilterGallery",
}).make({
  init: () => ({
    active: [
      { column: "status", value: "ok" },
      { column: "status", value: "warn" },
    ],
    last: null,
    search: "agent",
    sortColumn: "cpu",
    sortDir: "desc",
  }),
  update: {
    ChangedSearch: ($, { value }) => $.evolve({ search: value }),
    PressedRow: ($, { name }) => $.evolve({ last: name }),
    PressedSort: ($, { column }) =>
      $.evolve(
        $.model.sortColumn === column
          ? { sortDir: $.model.sortDir === "asc" ? "desc" : "asc" }
          : { sortColumn: column, sortDir: "asc" }
      ),
    ToggledFacet: ($, toggled) => {
      const present = $.model.active.some(
        (filter) =>
          filter.column === toggled.column && filter.value === toggled.value
      );
      return $.evolve({
        active: present
          ? $.model.active.filter(
              (filter) =>
                filter.column !== toggled.column ||
                filter.value !== toggled.value
            )
          : [
              ...$.model.active,
              { column: toggled.column, value: toggled.value },
            ],
      });
    },
  },
  view: (h, model) => {
    // Filtering is the page's job — the bar only reported the state — so
    // the specimen filters and sorts its own rows here, purely.
    const statuses = new Set(model.active.map((filter) => filter.value));
    const rows = ROWS.filter(
      (row) =>
        row.name.includes(model.search) &&
        (statuses.size === 0 || statuses.has(row.status))
    ).toSorted(compareRows(model.sortColumn));
    const sorted = model.sortDir === "asc" ? rows : rows.toReversed();
    return h.section
      .attrs({ "aria-label": "DataTable filter bar" })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("DataTable filter bar")),
        h.div.class("panel-body").children(
          DataTableFilterBar(h, {
            active: model.active,
            facets: STATUS_FACETS,
            id: "gallery-datatable-filter",
            onSearch: (value) =>
              DataTableFilterGalleryMessage.ChangedSearch({ value }),
            onToggleFacet: (filter: DataTableFilter<"status">) =>
              DataTableFilterGalleryMessage.ToggledFacet(filter),
            placeholder: "Filter machines",
            search: model.search,
            searchLabel: "Search machines",
          }),
          DataTable(h, {
            caption: "Machines by the active filters",
            columns: [
              { key: "name", label: "Machine" },
              { key: "status", label: "Status" },
              { align: "end", key: "cpu", label: "CPU %" },
            ],
            empty: "No machines match.",
            onRowActivate: (row: DemoRow) =>
              DataTableFilterGalleryMessage.PressedRow({ name: row.name }),
            onSortColumn: (column) =>
              DataTableFilterGalleryMessage.PressedSort({ column }),
            row: (rowH, { row }) =>
              rowH.tr
                .key(row.name)
                .children(
                  rowH.td.children(row.name),
                  rowH.td.children(StatusBadge(rowH, row.status)),
                  Num(rowH, `${row.cpu}`)
                ),
            rowKey: (row) => row.name,
            rows: sorted,
            sort: { column: model.sortColumn, dir: model.sortDir },
          }),
          h.p
            .class("muted")
            .children(
              model.last === null
                ? "Type to search, toggle a status facet, or sort the table."
                : `Last activated row: ${model.last}`
            )
        )
      );
  },
});
