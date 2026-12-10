// The DataTable states' contract (DS-22): four source states as one
// vocabulary — live renders nothing, loading renders the skeleton
// shaped like the table it waits for, error announces itself with the
// caller's reason, stale keeps the data on screen and says how old it
// is. Empty stays the core's own state (the source answered, zero
// rows) and is deliberately not duplicated here. Assertions run
// INSIDE the Effect scope: a TestHost root read after Effect.scoped
// completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { TableState } from "../src/datatable/states/index.ts";
import { TableStates } from "../src/datatable/states/index.ts";

const ProbeMessage = UiSchema.TaggedEnum({ P: {} });

const statesOf = (state: TableState) =>
  Html.component({
    message: ProbeMessage,
    model: Schema.Null,
    name: "StatesProbe",
  }).make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.div.children(
        TableStates(h, {
          loading: { columns: 3, label: "Loading machines" },
          state,
        })
      ),
  });

describe("the table states", () => {
  it.effect("live says nothing — a healthy table needs no banner", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(statesOf({ kind: "live" }), {});
      const banners = Locator.all(
        root.container,
        Locator.className("table-state")
      );
      assert.lengthOf(banners, 0);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("loading renders the skeleton shaped like the table", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(statesOf({ kind: "loading" }), {});
      const skeleton = Locator.all(
        root.container,
        Locator.attr("aria-busy", "true")
      );
      assert.isAtLeast(skeleton.length, 1);
      // The skeleton never paints words — its label is the
      // announcement, carried as the busy region's own name.
      const busy = root.get(Locator.attr("aria-busy", "true"));
      assert.equal(busy.attrs?.["aria-label"], "Loading machines");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("error announces itself with the caller's reason", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        statesOf({
          kind: "error",
          reason: "The Kubernetes API refused this read.",
        }),
        {}
      );
      const alert = root.get(Locator.attr("role", "alert"));
      assert.include(
        Locator.textOf(alert),
        "The Kubernetes API refused this read."
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("stale says how old the readings are, as words", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        statesOf({ kind: "stale", since: "as of 14:02" }),
        {}
      );
      const banner = root.get(Locator.className("table-state-stale"));
      assert.include(Locator.textOf(banner), "as of 14:02");
      assert.include(Locator.textOf(banner), "last good readings");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("stale without a since still says what it is showing", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(statesOf({ kind: "stale" }), {});
      const banner = root.get(Locator.className("table-state-stale"));
      assert.include(Locator.textOf(banner), "has not answered since");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
