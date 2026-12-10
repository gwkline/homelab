// The text field contract: a visible label names the input through
// `for`/`id`, a placeholder stays an example, an error is described and
// marks the input invalid, and the search field's clear is the model's
// decision — the button only sends the caller's message.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { SearchField, TextField } from "../src/textfield/index.ts";

const Message = UiSchema.TaggedEnum({
  Cleared: {},
  Updated: { value: Schema.String },
});

const Probe = Html.component({
  message: Message,
  model: Schema.Struct({ value: Schema.String }),
  name: "TextFieldProbe",
  props: Schema.Struct({
    disabled: Schema.optional(Schema.Boolean),
    error: Schema.optional(Schema.String),
    kind: Schema.Literals(["text", "search"]),
    shortcut: Schema.optional(Schema.String),
  }),
}).make({
  init: () => ({ value: "" }),
  update: {
    Cleared: () => ({ value: "" }),
    Updated: ($, { value }) => $.set({ value }),
  },
  view: (h, model) => {
    const common = {
      disabled: h.props.disabled,
      error: h.props.error,
      id: "field",
      label: "Name",
      onUpdate: (value: string) => Message.Updated({ value }),
      placeholder: "e.g. web-01",
      value: model.value,
    };
    return h.props.kind === "search"
      ? SearchField(h, {
          ...common,
          onClear: () => Message.Cleared(),
          shortcut: h.props.shortcut,
        })
      : TextField(h, common);
  },
});

const inputOf = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>
) => Locator.get(root.container, Locator.tag("input"));

const clearOf = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>
) => root.query(Locator.attr("aria-label", "Clear search"));

const typed = <Model, Msg, Events>(
  root: TestHost.TestRoot<Model, Msg, Events>,
  value: string
) => {
  Locator.fire(inputOf(root), "input", { checked: false, value });
  return TestHost.settle;
};

describe("the text field", () => {
  it.effect(
    "the label names the input, and the placeholder is only an example",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, { kind: "text" });
        const input = inputOf(root);
        const label = Locator.get(root.container, Locator.tag("label"));
        assert.equal(label.attrs.for, "field");
        assert.equal(input.attrs.id, "field");
        assert.equal(Locator.textOf(label), "Name");
        assert.equal(input.attrs.placeholder, "e.g. web-01");
        assert.isUndefined(input.attrs["aria-label"]);
        assert.isUndefined(input.attrs["aria-invalid"]);
        assert.isUndefined(input.attrs["aria-describedby"]);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("an error is described by the input, which is marked invalid", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        error: "Enter a name",
        kind: "text",
      });
      const input = inputOf(root);
      const error = Locator.get(
        root.container,
        Locator.attr("id", "field-error")
      );
      assert.equal(input.attrs["aria-invalid"], "true");
      assert.equal(input.attrs["aria-describedby"], "field-error");
      assert.equal(error.attrs.role, "alert");
      assert.equal(Locator.textOf(error), "Enter a name");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a disabled field sets the native attribute", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {
        disabled: true,
        kind: "text",
      });
      const input = inputOf(root);
      assert.equal(input.attrs.disabled, "");
      assert.isUndefined(input.attrs["aria-disabled"]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the search field", () => {
  it.effect("the leading icon is the search icon", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, { kind: "search" });
      assert.isDefined(root.query(Locator.tag("search")));
      const use = Locator.get(root.container, Locator.tag("use"));
      assert.equal(use.attrs.href, "#icon-search");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "the shortcut hint is text in a kbd, not an installed binding",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {
          kind: "search",
          shortcut: "⌘K",
        });
        const hint = Locator.get(root.container, Locator.tag("kbd"));
        assert.equal(Locator.textOf(hint), "⌘K");
        assert.throws(
          () =>
            Locator.fire(inputOf(root), "keydown", { key: "k", meta: true }),
          /nothing handles/u
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("clear appears with text and clears through the model", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, { kind: "search" });
      assert.isUndefined(clearOf(root));

      yield* typed(root, "node-1");
      assert.equal(root.model()?.value, "node-1");
      assert.equal(inputOf(root).props.value, "node-1");
      const clear = clearOf(root);
      assert.isDefined(clear);
      if (clear === undefined) {
        return;
      }

      Locator.fire(clear, "click");
      yield* TestHost.settle;
      assert.equal(root.model()?.value, "");
      assert.equal(inputOf(root).props.value, "");
      assert.isUndefined(clearOf(root));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
