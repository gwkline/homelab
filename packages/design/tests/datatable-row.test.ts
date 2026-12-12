// The row-selection contract: the header reports the real third state
// from the page's keys, the bar appears only with a selection and says
// its count in words, every toggle leaves as the page's typed message,
// and both the count and select-all stop at the rows actually shown.
// Assertions run INSIDE the Effect scope: a TestHost root read after
// Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { DataTable, Num } from "../src/datatable/core/table.ts";
import {
  DataTableBulkBar,
  DataTableSelectionCell,
  DataTableSelectionHeader,
  selectionState,
} from "../src/datatable/row/index.ts";

interface Machine {
  readonly cpu: number;
  readonly name: string;
}

const ROWS: readonly Machine[] = [
  { cpu: 12, name: "server" },
  { cpu: 87, name: "agent-1" },
  { cpu: 34, name: "agent-2" },
  { cpu: 96, name: "build-1" },
  { cpu: 8, name: "agent-3" },
];

const ROW_KEYS = ROWS.map((row) => row.name);

const RowMessage = UiSchema.TaggedEnum({
  Deleted: { count: Schema.Finite },
  PressedSort: {},
  ToggledAll: { checked: Schema.Boolean },
  ToggledRow: { checked: Schema.Boolean, key: Schema.String },
});

const RowModel = Schema.Struct({ selected: Schema.Array(Schema.String) });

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

const probe = (initial: readonly string[]) =>
  Html.component({
    message: RowMessage,
    model: RowModel,
    name: "RowProbe",
  }).make({
    init: () => ({ selected: [...initial] }),
    update: {
      Deleted: ($) => $.evolve({ selected: [] }),
      PressedSort: ($) => $.evolve({}),
      ToggledAll: ($, { checked }) =>
        $.evolve({ selected: toggleAll($.model.selected, checked) }),
      ToggledRow: ($, { checked, key }) =>
        $.evolve({ selected: toggleRow($.model.selected, key, checked) }),
    },
    view: (h, model) => {
      const selection = { rowKeys: ROW_KEYS, selectedKeys: model.selected };
      return h.div.children(
        DataTableSelectionHeader(h, {
          label: "Select all rows on this page",
          onToggleAll: (checked) => RowMessage.ToggledAll({ checked }),
          selection,
        }),
        DataTableBulkBar(h, {
          actions: [
            {
              label: "Delete",
              onClick: (count) => RowMessage.Deleted({ count }),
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
          onSortColumn: () => RowMessage.PressedSort(),
          row: (rowH, { row }) =>
            rowH.tr.key(row.name).children(
              DataTableSelectionCell(rowH, {
                label: `Select ${row.name}`,
                onToggle: (checked) =>
                  RowMessage.ToggledRow({ checked, key: row.name }),
                rowKey: row.name,
                selected: model.selected.includes(row.name),
              }),
              rowH.td.children(row.name),
              Num(rowH, `${row.cpu}`)
            ),
          rowKey: (row) => row.name,
          rows: ROWS,
        })
      );
    },
  });

describe("the DataTable row selection", () => {
  it.effect(
    "the header shows the real third state when only some rows are selected",
    () =>
      Effect.gen(function* () {
        assert.equal(
          selectionState({ rowKeys: ROW_KEYS, selectedKeys: [] }),
          "none"
        );
        assert.equal(
          selectionState({ rowKeys: ROW_KEYS, selectedKeys: ["agent-1"] }),
          "some"
        );
        assert.equal(
          selectionState({ rowKeys: ROW_KEYS, selectedKeys: ROW_KEYS }),
          "all"
        );
        const root = yield* TestHost.mount(probe(["agent-1", "build-1"]), {});
        const check = root.get(Locator.className("datatable-selection-check"));
        assert.equal(check.attrs?.["data-state"], "some");
        assert.equal(check.attrs?.["data-indeterminate"], "");
        assert.include(
          Locator.textOf(
            root.get(Locator.className("datatable-selection-header"))
          ),
          "2 of 5 rows on this page are selected."
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("the header is checked and unchecked as the keys say", () =>
    Effect.gen(function* () {
      const all = yield* TestHost.mount(probe(ROW_KEYS), {});
      const checkedHeader = all.get(
        Locator.className("datatable-selection-check")
      );
      assert.equal(checkedHeader.attrs?.["data-state"], "all");
      assert.isUndefined(checkedHeader.attrs?.["data-indeterminate"]);

      const none = yield* TestHost.mount(probe([]), {});
      const noneHeader = none.get(
        Locator.className("datatable-selection-check")
      );
      assert.equal(noneHeader.attrs?.["data-state"], "none");
      assert.isUndefined(none.query(Locator.className("datatable-bulk-bar")));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("the bar says the count and the action in words", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(probe(["agent-1", "build-1"]), {});
      const bar = root.get(Locator.className("datatable-bulk-bar"));
      assert.include(Locator.textOf(bar), "2 of 5 selected");
      assert.include(Locator.textOf(bar), "Delete 2");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a row toggle updates the page's key set through its message", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(probe(["agent-1"]), {});
      const lookup = (key: string) =>
        Locator.get(
          root.container,
          Locator.inside(
            Locator.attr("data-row-key", key),
            Locator.tag("input")
          )
        );
      const input = lookup("agent-2");
      assert.equal(input.props.checked, false);
      Locator.fire(input, "change", { checked: true });
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.selected, ["agent-1", "agent-2"]);
      assert.equal(lookup("agent-2").props.checked, true);
      assert.include(
        Locator.textOf(root.get(Locator.className("datatable-bulk-bar"))),
        "2 of 5 selected"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("select-all and the count stop at the rows the page shows", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        probe(["agent-1", "build-1", "off-screen"]),
        {}
      );
      const bar = root.get(Locator.className("datatable-bulk-bar"));
      assert.include(Locator.textOf(bar), "2 of 5 selected");
      assert.include(Locator.textOf(bar), "Delete 2");

      const header = root.get(Locator.className("datatable-selection-check"));
      const toggle = Locator.get(header, Locator.tag("input"));
      Locator.fire(toggle, "change", { checked: true });
      yield* TestHost.settle;
      const next = root.model();
      assert.ok(next !== undefined);
      assert.sameMembers([...next.selected], ["off-screen", ...ROW_KEYS]);
      assert.include(
        Locator.textOf(root.get(Locator.className("datatable-bulk-bar"))),
        "5 of 5 selected"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
