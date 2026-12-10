// The URL codec's gallery entry (DS-21): a small table and the value its
// state encodes to, printed beside it, so the screenshot shows the codec's
// own words rather than a prose description of them. Pure rendering: the
// specimen is a fixed state, because the codec has no interactions.
import {
  decodeDataTableUrl,
  encodeDataTableUrl,
} from "@homelab/design/DataTable/Url";
import type {
  DataTableUrlConfig,
  DataTableUrlState,
} from "@homelab/design/DataTable/Url";
import type { Html } from "effect/ui/html";

type Column = "cpu" | "name" | "status";

const COLUMNS: readonly Column[] = ["name", "status", "cpu"];

const CONFIG: DataTableUrlConfig<Column> = {
  columns: COLUMNS,
  key: "gallery-machines",
};

const STATE: DataTableUrlState<Column> = {
  columns: { hidden: ["cpu"], order: ["status", "name", "cpu"] },
  filters: [{ column: "status", value: "ok" }],
  selection: ["agent-1"],
  sort: { column: "name", dir: "asc" },
};

const EMPTY: DataTableUrlState<Column> = {
  columns: undefined,
  filters: [],
  selection: [],
  sort: undefined,
};

const LABELS: Readonly<Record<Column, string>> = {
  cpu: "CPU %",
  name: "Machine",
  status: "Status",
};

interface DemoRow {
  readonly cpu: number;
  readonly name: string;
  readonly status: string;
}

const ROWS: readonly DemoRow[] = [
  { cpu: 12, name: "server", status: "ok" },
  { cpu: 34, name: "agent-1", status: "ok" },
  { cpu: 87, name: "agent-2", status: "warn" },
];

export const DataTableUrlGallery = <M>(h: Html.H<M>) => {
  const encoded = encodeDataTableUrl(CONFIG, STATE);
  const decoded = decodeDataTableUrl(CONFIG, encoded, EMPTY);
  const visible = (STATE.columns?.order ?? COLUMNS).filter(
    (column) => !(STATE.columns?.hidden ?? []).includes(column)
  );
  return h.section
    .attrs({ "aria-label": "DataTable URL state" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("DataTable URL state")),
      h.div
        .class("panel-body")
        .children(
          h.table
            .class("data-table")
            .children(
              h.caption
                .class("sr-only")
                .children("Machines as the encoded state arranges them"),
              h.thead.children(
                h.tr.children(
                  ...visible.map((column) =>
                    h.th
                      .class(column === "cpu" ? "num" : "")
                      .children(LABELS[column])
                  )
                )
              ),
              h.tbody.children(
                ...ROWS.map((row) =>
                  h.tr
                    .key(row.name)
                    .children(
                      ...visible.map((column) =>
                        h.td
                          .class(column === "cpu" ? "num" : "")
                          .children(
                            column === "cpu" ? `${row.cpu}` : row[column]
                          )
                      )
                    )
                )
              )
            ),
          h.p
            .class("url-state-line")
            .children(
              h.span.class("url-state-label").children("Encoded: "),
              h.code.children(encoded)
            ),
          h.p
            .class("muted")
            .children(
              `Decoded back to sort ${decoded.sort?.column ?? "none"} and ${decoded.filters.length} filter(s) — the same words, read again.`
            )
        )
    );
};
