import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import type { DataTableNarrowColumn } from "@homelab/design/DataTable/Narrow";
// The narrow layout's gallery entry (DS-23): one row set rendered in
// both layouts, so the switch is visible without a viewport. The page
// owns that switch; this fragment only passes the modes and the
// columns' priorities as data, exactly as a page would.
import type { Html } from "effect/ui/html";

interface DemoRow {
  readonly cpu: number;
  readonly memory: number;
  readonly name: string;
  readonly role: string;
  readonly status: string;
}

type DemoColumn = "cpu" | "memory" | "name" | "role" | "status";

const ROWS: readonly DemoRow[] = [
  {
    cpu: 12,
    memory: 41,
    name: "server",
    role: "control-plane",
    status: "ok",
  },
  {
    cpu: 87,
    memory: 63,
    name: "agent-1",
    role: "worker",
    status: "warn",
  },
  {
    cpu: 96,
    memory: 91,
    name: "build-1",
    role: "builder",
    status: "danger",
  },
];

// The array order is the table's column order; priority is what the
// card orders by, so the first priority is the card title.
const COLUMNS: readonly DataTableNarrowColumn<DemoColumn, DemoRow>[] = [
  { cell: (row) => row.name, key: "name", label: "Machine", priority: 1 },
  { cell: (row) => row.status, key: "status", label: "Status", priority: 2 },
  {
    align: "end",
    cell: (row) => `${row.cpu}`,
    key: "cpu",
    label: "CPU %",
    priority: 3,
  },
  {
    align: "end",
    cell: (row) => `${row.memory}`,
    key: "memory",
    label: "Memory %",
    priority: 4,
  },
  { cell: (row) => row.role, key: "role", label: "Role", priority: 5 },
];

export const DataTableNarrowGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "DataTable narrow layout" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(
          h.h2.class("panel-title").children("DataTable narrow layout")
        ),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The same rows: a table on a wide viewport, cards once the caller decides the columns no longer fit. The card titles come from the first priority, and the fields it cannot show are named below it."
          ),
        h.h3.class("panel-title").children("Table mode"),
        DataTableNarrow(h, {
          caption: "Machines in table mode",
          columns: COLUMNS,
          empty: "No machines.",
          mode: "table",
          rowKey: (row: DemoRow) => row.name,
          rows: ROWS,
        }),
        h.h3.class("panel-title").children("Card mode"),
        DataTableNarrow(h, {
          caption: "Machines in card mode",
          columns: COLUMNS,
          empty: "No machines.",
          mode: "cards",
          rowKey: (row: DemoRow) => row.name,
          rows: ROWS,
          visibleFields: 3,
        })
      )
    );
