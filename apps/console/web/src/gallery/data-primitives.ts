import { DataTable } from "@homelab/design/DataTable";
import { SavedFilters } from "@homelab/design/DataTable/SavedFilters";
import { TableStates } from "@homelab/design/DataTable/States";
import { LineChart } from "@homelab/design/LineChart";
import { ResultSummary } from "@homelab/design/ResultSummary";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const BASE = 1_793_523_600_000;
const ROWS = [{ name: "api-1" }];

const panel = <M>(h: Html.H<M>, label: string, content: View.Content<M>) =>
  h.section
    .attrs({ "aria-label": label })
    .class("panel")
    .children(
      GalleryHeading(h, label),
      h.div.class("panel-body").children(content)
    );

export const DataPrimitivesMessage = UiSchema.TaggedEnum({
  Noop: {},
});
const noop = DataPrimitivesMessage.Noop();
const ignoreValue = (_value: string) => noop;

export const DataPrimitivesGallery = Html.component({
  message: DataPrimitivesMessage,
  model: Schema.Struct({}),
  name: "DataPrimitivesGallery",
}).make({
  init: () => ({}),
  update: {
    Noop: ($) => $.model,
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
          panel(
            h,
            "SavedFilters",
            SavedFilters(h, {
              name: "Production",
              onName: ignoreValue,
              onOpen: noop,
              onRemove: noop,
              onRename: noop,
              onSave: noop,
              onSelected: ignoreValue,
              options: [],
              selected: "",
            })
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
                onSortColumn: () => noop,
                row: (rowH, { row }) =>
                  rowH.tr.children(rowH.td.children(row.name)),
                rowKey: (row) => row.name,
                rows: ROWS,
              })
            ),
          panel(
            h,
            "LineChart",
            h.div.children(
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
          panel(
            h,
            "ResultSummary",
            h.div.children(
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
