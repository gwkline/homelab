// The toggle primitives' contract: each is a real <input type="checkbox">
// (a Switch adds role="switch"), the label wraps the input so the words
// are the control's accessible name, the input holds the checked truth,
// and a change is one message through the consumer's update path — the
// view then renders the new model. Disabled is the native attribute plus
// aria-disabled, and a disabled control sends nothing.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Checkbox } from "../src/checkbox/checkbox.ts";
import { Switch } from "../src/checkbox/switch.ts";

const ToggleMessage = UiSchema.TaggedEnum({
  Toggled: { checked: Schema.Boolean },
});

const ToggleProps = Schema.Struct({
  disabled: Schema.optional(Schema.Boolean),
  hint: Schema.optional(Schema.String),
  initial: Schema.optional(Schema.Boolean),
});

const CheckboxProbe = Html.component({
  message: ToggleMessage,
  model: Schema.Struct({ checked: Schema.Boolean }),
  name: "CheckboxProbe",
  props: ToggleProps,
}).make({
  init: ($) => ({ checked: $.props.initial === true }),
  update: { Toggled: ($, { checked }) => $.evolve({ checked }) },
  view: (h, model) =>
    Checkbox(h, {
      onToggle: ({ checked }) => ToggleMessage.Toggled({ checked }),
      props: {
        checked: model.checked,
        disabled: h.props.disabled,
        hint: h.props.hint,
        label: "Accept the terms",
      },
    }),
});

const SwitchProbe = Html.component({
  message: ToggleMessage,
  model: Schema.Struct({ checked: Schema.Boolean }),
  name: "SwitchProbe",
  props: ToggleProps,
}).make({
  init: ($) => ({ checked: $.props.initial === true }),
  update: { Toggled: ($, { checked }) => $.evolve({ checked }) },
  view: (h, model) =>
    Switch(h, {
      onToggle: ({ checked }) => ToggleMessage.Toggled({ checked }),
      props: {
        checked: model.checked,
        disabled: h.props.disabled,
        hint: h.props.hint,
        label: "Notifications",
      },
    }),
});

const input = Locator.attr("type", "checkbox");
const setting = {
  value: "on",
  checked: true,
  composing: false,
  inputType: "",
  files: [],
};

describe("Checkbox", () => {
  it.effect("names its native checkbox from the wrapping label", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(CheckboxProbe, { initial: false });
      const box = HtmlLocator.getByRole(root.container, "checkbox", {
        name: "Accept the terms",
      });
      const element = root.get(input);
      assert.equal(element.tag, "input");
      assert.equal(root.get(Locator.tag("label")).tag, "label");
      assert.equal(HtmlLocator.checked(element), false);
      assert.isDefined(box);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "keeps the checked truth in the input and follows the update path",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(CheckboxProbe, { initial: true });
        assert.equal(HtmlLocator.checked(root.get(input)), true);
        Locator.fire(root.get(input), "change", setting);
        yield* TestHost.settle;
        assert.equal(HtmlLocator.checked(root.get(input)), true);
        const label = root.get(Locator.tag("label"));
        assert.isTrue(label.attrs?.class?.split(" ").includes("is-checked"));
        Locator.fire(root.get(input), "change", { ...setting, checked: false });
        yield* TestHost.settle;
        assert.equal(HtmlLocator.checked(root.get(input)), false);
        assert.isTrue(
          root
            .get(Locator.tag("label"))
            .attrs?.class?.split(" ")
            .includes("is-unchecked") === true
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders a hint under the label", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(CheckboxProbe, {
        hint: "Only for this session",
      });
      assert.isDefined(
        Locator.get(root.container, Locator.text("Only for this session"))
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "is natively disabled, reports aria-disabled, and sends nothing",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(CheckboxProbe, { disabled: true });
        const element = root.get(input);
        if (element._tag !== "Element") {
          assert.fail("the toggle must render an element");
        }
        assert.equal(element.attrs?.disabled, "");
        assert.equal(element.attrs?.["aria-disabled"], "true");
        assert.isTrue(
          root
            .get(Locator.tag("label"))
            .attrs?.class?.split(" ")
            .includes("is-disabled") === true
        );
        // A disabled box gets no change handler, so there is nothing to
        // send: the browser would not deliver a change either.
        assert.isUndefined(element.handlers.change);
        assert.equal(HtmlLocator.checked(element), false);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("Switch", () => {
  it.effect(
    "is a checkbox with the switch role, named by its wrapping label",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(SwitchProbe, { initial: false });
        const element = root.get(input);
        assert.equal(element.tag, "input");
        assert.equal(element.attrs?.role, "switch");
        assert.isDefined(
          HtmlLocator.getByRole(root.container, "switch", {
            name: "Notifications",
          })
        );
        assert.equal(HtmlLocator.checked(element), false);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "keeps the checked truth in the input and follows the update path",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(SwitchProbe, { initial: false });
        Locator.fire(root.get(input), "change", setting);
        yield* TestHost.settle;
        assert.equal(HtmlLocator.checked(root.get(input)), true);
        assert.isTrue(
          root
            .get(Locator.tag("label"))
            .attrs?.class?.split(" ")
            .includes("is-checked") === true
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "is natively disabled, reports aria-disabled, and sends nothing",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(SwitchProbe, { disabled: true });
        const element = root.get(input);
        if (element._tag !== "Element") {
          assert.fail("the toggle must render an element");
        }
        assert.equal(element.attrs?.disabled, "");
        assert.equal(element.attrs?.["aria-disabled"], "true");
        assert.isTrue(
          root
            .get(Locator.tag("label"))
            .attrs?.class?.split(" ")
            .includes("is-disabled") === true
        );
        assert.isUndefined(element.handlers.change);
        assert.equal(HtmlLocator.checked(element), false);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
