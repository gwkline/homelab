// The DataTable core's contract (DS-18): honest aria-sort, caption
// and empty state carried from the seed; numeric alignment declared by
// the column and marked on cells through Num; density as data, not a
// stylesheet guess; and the row-activate affordance marked by the core
// only when the page supplies the message.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { DataTable, Num } from "../src/datatable/core/table.ts";

interface Machine {
  readonly name: string;
  readonly quota: number;
}

const ProbeMessage = UiSchema.TaggedEnum({
  PressedRow: { name: Schema.String },
  PressedSort: {},
});

// An explicitly typed empty row set: an untyped [] would infer the
// table's row type as never and the renderer's row would never name.
const EMPTY_ROWS: readonly Machine[] = [];

const Probe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "TableProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.children(
      DataTable(h, {
        caption: "Probe machines",
        columns: [
          { key: "name", label: "Machine" },
          { align: "end", key: "quota", label: "Quota" },
        ],
        density: "compact",
        empty: "No machines.",
        onRowActivate: (machine: Machine) =>
          ProbeMessage.PressedRow({ name: machine.name }),
        onSortColumn: () => ProbeMessage.PressedSort(),
        // The row-link contract's page half: the affordance attribute
        // rides this row's own builder, exactly as the gallery and
        // every page writes it — the core supplies the message and
        // never touches the built element.
        row: (rowH, { activate, row }) => {
          const base = rowH.tr
            .key(row.name)
            .attrs(activate === undefined ? {} : { "data-activate": "" });
          const wired =
            activate === undefined ? base : base.on("click", activate);
          return wired.children(
            rowH.td.children(row.name),
            Num(rowH, `${row.quota}`)
          );
        },
        rowKey: (machine) => machine.name,
        rows: [{ name: "agent-1", quota: 8 }],
        sort: { column: "quota", dir: "desc" },
      })
    ),
});

const Empty = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "EmptyProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.children(
      DataTable(h, {
        caption: "Probe machines",
        columns: [{ key: "name", label: "Machine" }],
        empty: "No machines match.",
        onSortColumn: () => ProbeMessage.PressedSort(),
        row: (rowH, { row }) =>
          rowH.tr.key(row.name).children(rowH.td.children(row.name)),
        rowKey: (machine) => machine.name,
        rows: EMPTY_ROWS,
      })
    ),
});

describe("the DataTable core", () => {
  it.effect("carries the caption and the honest aria-sort", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const caption = root.get(Locator.tag("caption"));
      assert.equal(Locator.textOf(caption), "Probe machines");
      const sorted = root.get(Locator.attr("aria-sort", "descending"));
      assert.include(Locator.textOf(sorted), "Quota");
      const unsorted = root.get(Locator.attr("aria-sort", "none"));
      assert.include(Locator.textOf(unsorted), "Machine");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("marks the numeric column's header and cell with one class", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const marked = Locator.all(root.container, Locator.className("num"));
      assert.isAtLeast(marked.length, 2);
      const texts = marked.map((element) => Locator.textOf(element));
      assert.ok(
        texts.some((text) => text.includes("Quota")),
        "the aligned header carries its label"
      );
      assert.ok(
        texts.some((text) => text.includes("8")),
        "the numeric cell carries its figure"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("density rides the wrap as a class", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const wrap = root.get(Locator.className("density-compact"));
      assert.include(Locator.textOf(wrap), "agent-1");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "marks rows with the activate affordance when the page wires it",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {});
        const row = root.get(Locator.attr("data-activate", ""));
        assert.include(Locator.textOf(row), "agent-1");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the empty state as words, not a blank table", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Empty, {});
      const empty = root.get(Locator.attr("role", "status"));
      assert.equal(Locator.textOf(empty), "No machines match.");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
