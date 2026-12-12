// The IconButton primitive's contract: the real button carries the name in
// aria-label, the icon is decorative, the tooltip adds a visual label on
// hover and keyboard focus, and Escape dismisses it. The label must never
// move into the tooltip alone.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { IconSprite } from "../src/icon/icon.ts";
import { IconButton } from "../src/iconbutton/index.ts";

const ProbeProps = Schema.Struct({
  defaultOpen: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  icon: Schema.String,
  label: Schema.String,
  tooltip: Schema.optional(Schema.String),
});

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "IconButtonProbe",
  props: ProbeProps,
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => h.div.children(IconSprite(h), IconButton(h, { props: h.props })),
});

interface Getter {
  readonly get: (locator: Locator.Locator) => TestHost.TestNode;
}

const buttonOf = (root: Getter) => root.get(Locator.tag("button"));

describe("the icon button", () => {
  it.effect(
    "is a real button named by its aria-label, with a decorative icon",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {
          icon: "power",
          label: "Restart",
        });
        const button = buttonOf(root);
        assert.equal(button.tag, "button");
        assert.equal(button.attrs?.["aria-label"], "Restart");
        assert.equal(button.attrs?.type, "button");
        assert.equal(
          root.get(Locator.className("icon")).attrs?.["aria-hidden"],
          "true"
        );
        assert.isUndefined(root.query(Locator.className("icon-button-tip")));
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("keeps the name on the control when a tooltip is present", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        icon: "power",
        label: "Restart",
        tooltip: "Restart",
      });
      const button = buttonOf(root);
      assert.equal(button.attrs?.["aria-label"], "Restart");
      // The label is not also the button's description.
      assert.isUndefined(button.attrs?.["aria-describedby"]);
      const tip = root.get(Locator.className("icon-button-tip"));
      assert.equal(tip.attrs?.["aria-hidden"], "true");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("opens the tooltip on keyboard focus", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        icon: "power",
        label: "Restart",
        tooltip: "Restart",
      });
      Locator.fire(buttonOf(root), "focus", { focusVisible: true });
      yield* TestHost.settle;
      const tip = root.get(Locator.className("icon-button-tip"));
      assert.equal(tip.attrs?.["data-open"], "");
      assert.equal(Locator.textOf(tip), "Restart");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("opens the tooltip after a hover delay", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        icon: "power",
        label: "Restart",
        tooltip: "Restart",
      });
      Locator.fire(buttonOf(root), "pointerenter");
      yield* TestHost.settle;
      yield* TestClock.adjust("600 millis");
      yield* TestHost.settle;
      assert.equal(
        root.get(Locator.className("icon-button-tip")).attrs?.["data-open"],
        ""
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("closes an open tooltip on Escape", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        defaultOpen: true,
        icon: "power",
        label: "Restart",
        tooltip: "Restart",
      });
      const button = buttonOf(root);
      Locator.fire(button, "keydown", { key: "Escape" });
      yield* TestHost.settle;
      const tip = root.get(Locator.className("icon-button-tip"));
      assert.isUndefined(tip.attrs?.["data-open"]);
      assert.equal(tip.attrs?.["data-closed"], "");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("does not press when disabled", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        disabled: true,
        icon: "power",
        label: "Restart",
      });
      assert.equal(buttonOf(root).attrs?.disabled, "");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
