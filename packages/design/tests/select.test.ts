// The Select and Menu contract: the trigger is a combobox whose
// aria-expanded tells the truth, the open list is a listbox of options with
// aria-selected on the chosen one, the keyboard opens, moves, selects and
// escapes, and a disabled option is present
// but cannot be picked. A Menu carries actions with the same mechanics.
import { it } from "@effect/vitest";
import { Menu } from "@homelab/design/Menu";
import { Effect } from "effect";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Select } from "../src/select/index.ts";

const OPTIONS = [
  { label: "System", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
  { disabled: true, label: "High contrast", value: "contrast" },
] as const;

const ACTIONS = [
  { label: "Restart", value: "restart" },
  { label: "Drain", value: "drain" },
  { disabled: true, label: "Delete", value: "delete" },
] as const;

const pointer = (pointerType: string, button = 0) => ({
  button,
  pointerType,
  x: 0,
  y: 0,
});

const keyEvent = (key: string) => ({
  alt: false,
  composing: false,
  ctrl: false,
  key,
  meta: false,
  shift: false,
});

const at = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  locator: Locator.Locator
) => Locator.get(root.container, locator);

const optionOf = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  value: string
) => at(root, Locator.attr("data-value", value));

describe("the select", () => {
  it.effect(
    "draws a combobox trigger that names its value and reports closed",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Select, {
          defaultValue: "dark",
          items: OPTIONS,
          label: "Theme",
        });
        const trigger = at(root, Locator.tag("button"));
        assert.equal(trigger.attrs.role, "combobox");
        assert.equal(trigger.attrs["aria-haspopup"], "listbox");
        assert.equal(trigger.attrs["aria-expanded"], "false");
        assert.isUndefined(trigger.attrs["aria-controls"]);
        assert.equal(
          Locator.textOf(at(root, Locator.className("select-value"))),
          "Dark"
        );
        assert.equal(
          Locator.textOf(at(root, Locator.className("select-label"))),
          "Theme"
        );
        assert.equal(optionOf(root, "dark").attrs.role, "option");
        assert.equal(optionOf(root, "dark").attrs["aria-selected"], "true");
        assert.equal(optionOf(root, "light").attrs["aria-selected"], "false");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a press opens a listbox of options and reports it expanded", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Select, {
        defaultValue: "dark",
        items: OPTIONS,
        label: "Theme",
      });
      Locator.fire(
        at(root, Locator.tag("button")),
        "mousedown",
        pointer("mouse")
      );
      yield* TestHost.settle;
      const trigger = at(root, Locator.tag("button"));
      const popup = at(root, Locator.attr("role", "listbox"));
      assert.equal(trigger.attrs["aria-expanded"], "true");
      assert.equal(trigger.attrs["aria-controls"], popup.attrs.id);
      assert.equal(popup.attrs["data-open"], "");
      assert.equal(optionOf(root, "dark").attrs["aria-selected"], "true");
      assert.equal(optionOf(root, "light").attrs["aria-selected"], "false");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("the disabled option is present but a pick leaves the value", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Select, {
        defaultOpen: true,
        defaultValue: "light",
        items: OPTIONS,
        label: "Theme",
      });
      const disabled = optionOf(root, "contrast");
      assert.equal(disabled.attrs["aria-disabled"], "true");
      Locator.fire(disabled, "click", pointer("touch"));
      yield* TestHost.settle;
      assert.equal(root.model()?.value, "light");
      assert.equal(optionOf(root, "contrast").attrs["aria-selected"], "false");
      assert.equal(root.model()?.open, true);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("the keyboard opens, moves and picks through the kit", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Select, {
        defaultValue: "light",
        items: OPTIONS,
        label: "Theme",
      });
      Locator.fire(
        at(root, Locator.tag("button")),
        "keydown",
        keyEvent("ArrowDown")
      );
      yield* TestHost.settle;
      assert.equal(
        at(root, Locator.tag("button")).attrs["aria-expanded"],
        "true"
      );
      const popup = at(root, Locator.attr("role", "listbox"));
      Locator.fire(popup, "keydown", keyEvent("ArrowDown"));
      yield* TestHost.settle;
      Locator.fire(popup, "keydown", keyEvent("Enter"));
      yield* TestHost.settle;
      assert.equal(root.model()?.value, "dark");
      assert.equal(root.model()?.open, false);
      assert.equal(optionOf(root, "dark").attrs["aria-selected"], "true");
      assert.equal(optionOf(root, "light").attrs["aria-selected"], "false");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("Escape closes the open list", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Select, {
        defaultOpen: true,
        defaultValue: "dark",
        items: OPTIONS,
        label: "Theme",
      });
      const popup = at(root, Locator.attr("role", "listbox"));
      Locator.fire(popup, "keydown", keyEvent("Escape"));
      yield* TestHost.settle;
      assert.equal(root.model()?.open, false);
      assert.equal(
        at(root, Locator.tag("button")).attrs["aria-expanded"],
        "false"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the menu", () => {
  it.effect("draws a menu trigger and a menu of actions", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Menu, {
        defaultOpen: true,
        items: ACTIONS,
        label: "Actions",
      });
      const trigger = at(root, Locator.tag("button"));
      const popup = at(root, Locator.attr("role", "menu"));
      assert.equal(trigger.attrs["aria-haspopup"], "menu");
      assert.equal(trigger.attrs["aria-expanded"], "true");
      assert.equal(popup.attrs["data-open"], "");
      assert.equal(trigger.attrs["aria-controls"], popup.attrs.id);
      assert.equal(popup.attrs["aria-labelledby"], trigger.attrs.id);
      assert.equal(optionOf(root, "restart").attrs.role, "menuitem");
      assert.equal(optionOf(root, "delete").attrs["aria-disabled"], "true");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("picking an action reports it and closes the menu", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Menu, {
        items: ACTIONS,
        label: "Actions",
      });
      Locator.fire(
        at(root, Locator.tag("button")),
        "mousedown",
        pointer("mouse")
      );
      yield* TestHost.settle;
      Locator.fire(optionOf(root, "restart"), "click", pointer("touch"));
      yield* TestHost.settle;
      assert.isTrue(
        root.emitted.some(
          (event) => event._tag === "Picked" && event.action === "restart"
        )
      );
      assert.equal(root.model()?.open, false);
      assert.equal(
        at(root, Locator.tag("button")).attrs["aria-expanded"],
        "false"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a disabled action sends nothing", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Menu, {
        defaultOpen: true,
        items: ACTIONS,
        label: "Actions",
      });
      Locator.fire(optionOf(root, "delete"), "click", pointer("touch"));
      yield* TestHost.settle;
      assert.equal(root.emitted.length, 0);
      assert.equal(root.model()?.open, true);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "keyboard opening, wrapping and typeahead keep actions separate from focus",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Menu, {
          items: ACTIONS,
          label: "Actions",
        });
        Locator.fire(
          at(root, Locator.tag("button")),
          "keydown",
          keyEvent("ArrowUp")
        );
        yield* TestHost.settle;
        assert.equal(optionOf(root, "drain").attrs.tabindex, "0");

        const press = (key: string) =>
          Locator.fire(
            at(root, Locator.attr("role", "menu")),
            "keydown",
            keyEvent(key)
          );
        press("End");
        yield* TestHost.settle;
        assert.equal(optionOf(root, "delete").attrs.tabindex, "0");
        press("Enter");
        yield* TestHost.settle;
        assert.equal(root.emitted.length, 0);
        assert.equal(root.model()?.open, true);

        press("ArrowDown");
        yield* TestHost.settle;
        assert.equal(optionOf(root, "restart").attrs.tabindex, "0");
        press("d");
        yield* TestHost.settle;
        assert.equal(optionOf(root, "drain").attrs.tabindex, "0");
        press("Enter");
        yield* TestHost.settle;
        assert.deepEqual(root.emitted, [{ _tag: "Picked", action: "drain" }]);
        assert.equal(root.model()?.open, false);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("Escape closes the open menu", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Menu, {
        defaultOpen: true,
        items: ACTIONS,
        label: "Actions",
      });
      Locator.fire(
        at(root, Locator.attr("role", "menu")),
        "keydown",
        keyEvent("Escape")
      );
      yield* TestHost.settle;
      assert.equal(root.model()?.open, false);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
