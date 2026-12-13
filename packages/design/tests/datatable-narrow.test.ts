// The narrow layout's contract (DS-23): the caller picks the mode and
// the columns' priorities, the card titles the first-priority field,
// and the fields a card cannot show are named rather than dropped. The
// row affordance is the same in both modes. Assertions run INSIDE the
// Effect scope: a TestHost root read after Effect.scoped completes sees
// an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { DataTableNarrowColumn } from "../src/datatable/narrow/index.ts";
import { DataTableNarrow } from "../src/datatable/narrow/index.ts";

interface Machine {
  readonly cpu: number;
  readonly name: string;
  readonly role: string;
  readonly status: string;
}

type Column = "cpu" | "name" | "role" | "status";

const ROWS: readonly Machine[] = [
  { cpu: 87, name: "agent-1", role: "worker", status: "warn" },
];

// Deliberately out of priority order: the card must sort by priority,
// while the table keeps this array order.
const COLUMNS: readonly DataTableNarrowColumn<Column, Machine>[] = [
  {
    align: "end",
    cell: (row) => `${row.cpu}`,
    key: "cpu",
    label: "CPU %",
    priority: 3,
  },
  { cell: (row) => row.status, key: "status", label: "Status", priority: 2 },
  { cell: (row) => row.role, key: "role", label: "Role", priority: 4 },
  { cell: (row) => row.name, key: "name", label: "Machine", priority: 1 },
];

const ProbeMessage = UiSchema.TaggedEnum({
  PressedRow: { name: Schema.String },
});

const Probe = Html.component({
  message: ProbeMessage,
  model: Schema.NullOr(Schema.String),
  name: "NarrowProbe",
}).make({
  init: () => null,
  update: {
    PressedRow: ($, { name }) => $.set(name),
  },
  view: (h, last) =>
    h.div.children(
      DataTableNarrow(h, {
        caption: "Machines",
        columns: COLUMNS,
        empty: "No machines.",
        mode: "table",
        onRowActivate: (row: Machine) =>
          ProbeMessage.PressedRow({ name: row.name }),
        rowKey: (row: Machine) => row.name,
        rows: ROWS,
      }),
      DataTableNarrow(h, {
        caption: "Machines",
        columns: COLUMNS,
        empty: "No machines.",
        mode: "cards",
        onRowActivate: (row: Machine) =>
          ProbeMessage.PressedRow({ name: row.name }),
        rowKey: (row: Machine) => row.name,
        rows: ROWS,
        visibleFields: 2,
      }),
      h.p.class("probe-last").children(last === null ? "none" : last)
    ),
});

const LinkProbe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "LinkProbe",
}).make({
  init: () => null,
  update: { PressedRow: ($) => $ },
  view: (h) =>
    h.div.children(
      ...(["table", "cards"] as const).map((mode) =>
        DataTableNarrow(h, {
          caption: "Machines",
          columns: COLUMNS,
          empty: "Empty",
          mode,
          rowHref: (row: Machine) => `/machines/${row.name}`,
          rowKey: (row: Machine) => row.name,
          rows: ROWS,
        })
      )
    ),
});

describe("the DataTable narrow layout", () => {
  it.effect("renders real links in both modes when requested", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(LinkProbe, {});
      const links = Locator.all(root.container, Locator.tag("a"));
      assert.equal(links.length, 2);
      for (const link of links) {
        assert.equal(
          Locator.all(link, Locator.attr("href", "/machines/agent-1")).length,
          1
        );
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("titles the card with the first-priority field", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const title = root.get(Locator.className("data-table-card-title"));
      assert.equal(Locator.textOf(title), "agent-1");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("names the fields the card hides instead of dropping them", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const fields = root.get(Locator.className("data-table-card-fields"));
      const shown = Locator.textOf(fields);
      assert.include(shown, "Status");
      assert.include(shown, "warn");
      assert.notInclude(shown, "CPU %");

      const more = root.get(Locator.className("data-table-card-more"));
      const hidden = Locator.textOf(more);
      assert.include(hidden, "CPU %");
      assert.include(hidden, "87");
      assert.include(hidden, "Role");
      assert.include(hidden, "worker");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("shows every column in table mode, priority order aside", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const headers = Locator.all(root.container, Locator.tag("th")).map(
        (element) => Locator.textOf(element)
      );
      assert.ok(headers.some((text) => text.includes("CPU %")));
      assert.ok(headers.some((text) => text.includes("Role")));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("carries the same activate affordance in both modes", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const tableRow = root.get(
        Locator.and(Locator.tag("tr"), Locator.attr("data-activate", ""))
      );
      assert.include(Locator.textOf(tableRow), "agent-1");
      const card = root.get(
        Locator.and(Locator.tag("li"), Locator.attr("data-activate", ""))
      );
      assert.include(Locator.textOf(card), "agent-1");

      Locator.fire(card, "click");
      yield* TestHost.settle;
      assert.equal(root.model(), "agent-1");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
