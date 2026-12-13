import { DataTable } from "@homelab/design/DataTable";
import { SavedFilters } from "@homelab/design/DataTable/SavedFilters";
import { TableStates } from "@homelab/design/DataTable/States";
import { LineChart } from "@homelab/design/LineChart";
import { ResultSummary } from "@homelab/design/ResultSummary";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const BASE = 1_793_523_600_000;
const ROWS = [{ name: "api-1" }];

export const DataPrimitivesMessage = UiSchema.TaggedEnum({
  Noop: {},
});

export const DataPrimitivesGallery = Html.component({
  message: DataPrimitivesMessage,
  model: Schema.Struct({ changed: Schema.Boolean }),
  name: "DataPrimitivesGallery",
}).make({
  init: () => ({ changed: false }),
  update: {
    Noop: ($) => $.evolve({ changed: !$.model.changed }),
  },
  view: (h) =>
    h.section
      .attrs({ "aria-label": "DataTable states" })
      .class("panel")
      .children(
        GalleryHeading(h, "DataTable states"),
        h.div.class("panel-body").children(
          TableStates(h, {
            loading: { columns: 4, label: "Loading machines" },
            state: { kind: "loading" },
          }),
          TableStates(h, {
            state: {
              kind: "error",
              reason:
                "The Kubernetes API refused this read — usage columns are blank.",
            },
          }),
          h.section
            .attrs({ "aria-label": "SavedFilters" })
            .class("panel")
            .children(
              GalleryHeading(h, "SavedFilters"),
              h.div.class("panel-body").children(
                SavedFilters(h, {
                  name: "Production",
                  onName: () => DataPrimitivesMessage.Noop(),
                  onOpen: DataPrimitivesMessage.Noop(),
                  onRemove: DataPrimitivesMessage.Noop(),
                  onRename: DataPrimitivesMessage.Noop(),
                  onSave: DataPrimitivesMessage.Noop(),
                  onSelected: () => DataPrimitivesMessage.Noop(),
                  options: [],
                  selected: "",
                })
              )
            ),
          h.div
            .attrs({ "aria-label": "Stale table example", role: "group" })
            .children(
              TableStates(h, {
                state: { kind: "stale", since: "updated at 14:02" },
              }),
              DataTable(h, {
                caption: "Last known machines",
                columns: [{ key: "name", label: "Machine" }],
                empty: "No machines match.",
                onSortColumn: () => DataPrimitivesMessage.Noop(),
                row: (rowH, { row }) =>
                  rowH.tr.children(rowH.td.children(row.name)),
                rowKey: (row) => row.name,
                rows: ROWS,
              })
            ),
          h.section
            .attrs({ "aria-label": "LineChart" })
            .class("panel")
            .children(
              GalleryHeading(h, "LineChart"),
              h.div.class("panel-body").children(
                LineChart(h, {
                  points: [
                    { at: BASE, value: 22 },
                    { at: BASE + 7_200_000, value: 48 },
                  ],
                  subject: "Requests",
                }),
                LineChart(h, { points: [], subject: "Requests" })
              )
            ),
          h.section
            .attrs({ "aria-label": "ResultSummary" })
            .class("panel")
            .children(
              GalleryHeading(h, "ResultSummary"),
              h.div.class("panel-body").children(
                ResultSummary(h, {
                  end: 20,
                  itemLabel: "machines",
                  start: 1,
                  total: 42,
                }),
                ResultSummary(h, {
                  end: 0,
                  itemLabel: "machines",
                  start: 0,
                  total: 0,
                })
              )
            )
        )
      ),
});
