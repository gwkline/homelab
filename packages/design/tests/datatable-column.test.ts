// The column control's contract (DS-20): the picker renders the page's
// current order and visibility, a pick leaves as the page's typed
// message that updates its model, and the key column's toggle is
// disabled with the reason in its words so a table never loses the
// column that names its rows. Assertions run INSIDE the Effect scope:
// a TestHost root read after Effect.scoped completes sees an unmounted
// tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { DataTableColumnState } from "../src/datatable/column/index.ts";
import { DataTableColumnControl } from "../src/datatable/column/index.ts";

const COLUMNS = Schema.Literals(["name", "cpu", "status", "memory"]);
type ColumnKey = typeof COLUMNS.Type;

const LABELS: Record<ColumnKey, string> = {
  cpu: "CPU %",
  memory: "Memory %",
  name: "Machine",
  status: "Status",
};

const KEY_COLUMN: ColumnKey = "name";

const ColumnMessage = UiSchema.TaggedEnum({
  MovedColumn: { direction: Schema.Literals(["up", "down"]), key: COLUMNS },
  ToggledColumn: { key: COLUMNS },
});

const ColumnModel = Schema.Struct({
  hidden: Schema.Array(COLUMNS),
  order: Schema.Array(COLUMNS),
});

const statesOf = (
  model: typeof ColumnModel.Type
): readonly DataTableColumnState<ColumnKey>[] =>
  model.order.map((key) => ({
    key,
    label: LABELS[key],
    visible: key === KEY_COLUMN || !model.hidden.includes(key),
  }));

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

const Probe = Html.component({
  message: ColumnMessage,
  model: ColumnModel,
  name: "ColumnProbe",
}).make({
  init: () => ({
    hidden: ["memory"],
    order: ["name", "cpu", "status", "memory"],
  }),
  update: {
    MovedColumn: ($, { direction, key }) =>
      $.evolve({ order: moved($.model.order, key, direction) }),
    ToggledColumn: ($, { key }) =>
      key === KEY_COLUMN
        ? $.set($.model)
        : $.evolve({
            hidden: $.model.hidden.includes(key)
              ? $.model.hidden.filter((hidden) => hidden !== key)
              : [...$.model.hidden, key],
          }),
  },
  view: (h, model) =>
    h.div.children(
      DataTableColumnControl(h, {
        columns: statesOf(model),
        defaultOpen: true,
        keyColumn: KEY_COLUMN,
        onMoveColumn: (move) => ColumnMessage.MovedColumn(move),
        onToggleColumn: (key) => ColumnMessage.ToggledColumn({ key }),
        table: "probe-columns",
      })
    ),
});

const pointer = { button: 0, pointerType: "touch", x: 0, y: 0 };

// A label lives in the item's inner text span, and the text locator only
// returns the innermost match, so find the item (which carries the role,
// the disabled state and the pick handler) by its text instead.
const itemOf = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  label: string
) => {
  const found = Locator.all(
    root.container,
    Locator.className("menu-item")
  ).find((element) => Locator.textOf(element) === label);
  assert.isDefined(found, `missing menu item ${label}`);
  return found;
};

const pick = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  label: string
) => Locator.fire(itemOf(root, label), "click", pointer);

describe("the DataTable column control", () => {
  it.effect("renders the caller's order and visibility", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      assert.equal(Locator.textOf(itemOf(root, "Hide CPU %")), "Hide CPU %");
      assert.equal(
        Locator.textOf(itemOf(root, "Show Memory %")),
        "Show Memory %"
      );
      assert.equal(
        Locator.textOf(itemOf(root, "Move Status up")),
        "Move Status up"
      );
      // The first column cannot move up; the last cannot move down.
      assert.equal(
        itemOf(root, "Move Machine up").attrs["aria-disabled"],
        "true"
      );
      assert.equal(
        itemOf(root, "Move Memory % down").attrs["aria-disabled"],
        "true"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("hides a shown column through the page's typed message", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      pick(root, "Hide CPU %");
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.hidden, ["memory", "cpu"]);
      assert.equal(Locator.textOf(itemOf(root, "Show CPU %")), "Show CPU %");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("shows a hidden column through the page's typed message", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      pick(root, "Show Memory %");
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.hidden, []);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("moves a column through the page's typed message", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      pick(root, "Move Status up");
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.order, [
        "name",
        "status",
        "cpu",
        "memory",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("refuses to hide the key column and says why", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const keyToggle = itemOf(
        root,
        "Hide Machine — key column, cannot be hidden"
      );
      assert.equal(keyToggle.attrs["aria-disabled"], "true");
      Locator.fire(keyToggle, "click", pointer);
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.hidden, ["memory"]);
      assert.deepEqual(root.model()?.order, [
        "name",
        "cpu",
        "status",
        "memory",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
