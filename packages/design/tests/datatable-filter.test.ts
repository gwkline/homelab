// The filter bar contract (DS-19): facet chips spell their value and the
// caller's count, the active set is removable through a labelled button,
// and every interaction leaves as the page's own typed messages — the bar
// itself never filters or counts.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type {
  DataTableFacet,
  DataTableFilter,
} from "../src/datatable/filter/index.ts";
import { DataTableFilterBar } from "../src/datatable/filter/index.ts";

const COLUMNS = Schema.Literals(["status", "role"]);

const FilterMessage = UiSchema.TaggedEnum({
  ChangedSearch: { value: Schema.String },
  ToggledFacet: { column: COLUMNS, value: Schema.String },
});

const FilterModel = Schema.Struct({
  active: Schema.Array(
    Schema.Struct({ column: COLUMNS, value: Schema.String })
  ),
  search: Schema.String,
});

const FACETS: readonly DataTableFacet<typeof COLUMNS.Type>[] = [
  {
    column: "status",
    label: "Status",
    values: [
      { count: 3, value: "ok" },
      { count: 2, value: "warn" },
    ],
  },
  {
    column: "role",
    label: "Role",
    values: [{ count: 4, value: "api" }],
  },
];

const Probe = Html.component({
  message: FilterMessage,
  model: FilterModel,
  name: "FilterProbe",
}).make({
  init: () => ({
    active: [{ column: "status", value: "ok" }],
    search: "",
  }),
  update: {
    ChangedSearch: ($, { value }) => $.evolve({ search: value }),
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
  view: (h, model) =>
    h.div.children(
      DataTableFilterBar(h, {
        active: model.active,
        facets: FACETS,
        id: "machines-filter",
        onSearch: (value) => FilterMessage.ChangedSearch({ value }),
        onToggleFacet: (filter: DataTableFilter<typeof COLUMNS.Type>) =>
          FilterMessage.ToggledFacet(filter),
        placeholder: "Filter machines",
        search: model.search,
        searchLabel: "Search machines",
      })
    ),
});

describe("the DataTable filter bar", () => {
  it.effect("renders each facet word with the caller's count", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const chips = Locator.all(
        root.container,
        Locator.className("facet-chip")
      );
      const texts = chips.map((element) => Locator.textOf(element));
      assert.ok(
        texts.some((text) => text.includes("ok") && text.includes("3"))
      );
      assert.ok(
        texts.some((text) => text.includes("warn") && text.includes("2"))
      );
      assert.ok(
        texts.some((text) => text.includes("api") && text.includes("4"))
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("marks the active facet pressed and spells it back as a chip", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const pressed = root.get(Locator.attr("aria-pressed", "true"));
      assert.include(Locator.textOf(pressed), "ok");
      const active = root.get(Locator.className("filter-active-chip"));
      assert.include(Locator.textOf(active), "Status: ok");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("removes an active filter through a labelled button", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const remove = root.get(
        Locator.attr("aria-label", "Remove filter Status ok")
      );
      assert.equal(remove.tag, "button");
      Locator.fire(remove, "click");
      yield* TestHost.settle;
      assert.isUndefined(
        root.query(Locator.attr("aria-label", "Remove filter Status ok"))
      );
      assert.deepEqual(root.model()?.active, []);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("toggles a facet through the typed message", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const warn = root.get(
        Locator.and(
          Locator.className("facet-chip"),
          Locator.attr("aria-pressed", "false"),
          Locator.text("warn")
        )
      );
      Locator.fire(warn, "click");
      yield* TestHost.settle;
      assert.deepEqual(root.model()?.active, [
        { column: "status", value: "ok" },
        { column: "status", value: "warn" },
      ]);
      const pressed = root.query(
        Locator.and(
          Locator.className("facet-chip"),
          Locator.attr("aria-pressed", "true"),
          Locator.text("warn")
        )
      );
      assert.isDefined(pressed);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "search edits leave as ChangedSearch and the model owns the value",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {});
        const input = Locator.get(root.container, Locator.tag("input"));
        Locator.fire(input, "input", { checked: false, value: "agent" });
        yield* TestHost.settle;
        assert.equal(root.model()?.search, "agent");
        assert.equal(
          Locator.get(root.container, Locator.tag("input")).props.value,
          "agent"
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
