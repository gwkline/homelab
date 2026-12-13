// The Drawer's contract: a preview that opens over the list without
// making the list modal, labelled by its title, closing only on the two
// typed requests a page can own (Escape and the close control), and
// showing exactly the body fragment it is handed on every pass — the
// drawer never keeps a copy of the row.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Drawer, drawerCloseReasons } from "../src/drawer/index.ts";

const Row = Schema.Struct({
  name: Schema.String,
  quota: Schema.Finite,
});

const DrawerProbeMessage = UiSchema.TaggedEnum({
  Closed: { reason: Schema.Literals(drawerCloseReasons) },
});

const DrawerProbe = Html.component({
  message: DrawerProbeMessage,
  model: Schema.Struct({
    open: Schema.Boolean,
    reason: Schema.NullOr(Schema.Literals(drawerCloseReasons)),
  }),
  name: "DrawerProbe",
  props: Schema.Struct({
    open: Schema.Boolean,
    row: Row,
    title: Schema.String,
  }),
}).make({
  init: ($) => ({ open: $.props.open, reason: null }),
  update: {
    Closed: ($, { reason }) => $.evolve({ open: false, reason }),
  },
  view: (h, model) =>
    h.div.children(
      h.p
        .class("drawer-probe-list")
        .children(`Rows behind: ${h.props.row.name}`),
      Drawer(h, {
        body: h.dl
          .class("facts")
          .children(
            h.dt.children("Machine"),
            h.dd.children(h.props.row.name),
            h.dt.children("Quota"),
            h.dd.children(`${h.props.row.quota}`)
          ),
        onClose: (reason) => DrawerProbeMessage.Closed({ reason }),
        open: model.open,
        title: h.props.title,
      })
    ),
});

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const mountProbe = (name: string, quota: number) =>
  TestHost.mount(DrawerProbe, {
    open: true,
    row: { name, quota },
    title: name,
  });

const pointer = (pointerType: string) => ({
  button: 0,
  pointerType,
  x: 0,
  y: 0,
});

describe("the drawer", () => {
  it.effect(
    "is a non-modal dialog labelled by its title, over a live list",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountProbe("web-01", 8);
          const drawer = root.get(Locator.attr("role", "dialog"));
          assert.equal(drawer.attrs?.["aria-modal"], "false");
          assert.include(Locator.textOf(root.container), "Rows behind: web-01");

          const title = root.get(Locator.className("drawer-title"));
          assert.equal(Locator.textOf(title), "web-01");
          assert.equal(drawer.attrs?.["aria-labelledby"], title.attrs?.id);
        })
      )
  );

  it.effect("Escape sends the caller's close message", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountProbe("web-01", 8);
        Locator.fire(root.get(Locator.attr("role", "dialog")), "keydown", {
          key: "Escape",
        });
        yield* TestHost.settle;
        assert.equal(root.model()?.reason, "escape-key");
        assert.isFalse(root.model()?.open);
        assert.isUndefined(root.query(Locator.attr("role", "dialog")));
      })
    )
  );

  it.effect("the close control sends the caller's close message", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountProbe("web-01", 8);
        Locator.fire(
          root.get(Locator.attr("aria-label", "Close web-01")),
          "click",
          pointer("mouse")
        );
        yield* TestHost.settle;
        assert.equal(root.model()?.reason, "close-press");
        assert.isFalse(root.model()?.open);
      })
    )
  );

  it.effect(
    "renders exactly the body it is given and follows the row beneath",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountProbe("web-01", 8);
          const body = root.get(Locator.className("drawer-body"));
          assert.equal(Locator.textOf(body), "Machineweb-01Quota8");
          assert.equal(Locator.all(body, Locator.tag("dt")).length, 2);
          assert.equal(Locator.all(body, Locator.tag("dd")).length, 2);

          root.setProps({
            open: true,
            row: { name: "db-01", quota: 4 },
            title: "db-01",
          });
          yield* TestHost.settle;
          const updated = root.get(Locator.className("drawer-body"));
          assert.equal(Locator.textOf(updated), "Machinedb-01Quota4");
          assert.include(Locator.textOf(root.container), "Rows behind: db-01");
        })
      )
  );
});
