// The keyboard layer's contract: a declared key emits exactly one typed
// message carrying the key, the same registry renders every binding with
// its description in the help overlay, and a declaration the kit cannot
// bind stops construction instead of becoming a listener that never fires.
import { it } from "@effect/vitest";
import { KeyboardHelp } from "@homelab/design/Keyboard/Help";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { KeyboardShortcut } from "../src/keyboard/index.ts";
import { bindShortcuts } from "../src/keyboard/index.ts";

const REGISTRY: readonly KeyboardShortcut[] = [
  { description: "Go to Machines", key: "g m" },
  { description: "Go to Pods", key: "g p" },
  { description: "Open the command palette", key: "mod k" },
  { description: "Show keyboard shortcuts", key: "?" },
];

const Message = UiSchema.TaggedEnum({
  ClosedHelp: {},
  OpenedHelp: {},
  Pressed: { key: Schema.String },
});

// The probe keeps the registry open state, so the page's decision about a
// shortcut shows up as model data and the overlay closes through the
// dialog's own typed request rather than a DOM side effect.
const probe = (open: boolean) =>
  Html.component({
    message: Message,
    model: Schema.Struct({
      open: Schema.Boolean,
      pressed: Schema.Array(Schema.String),
    }),
    name: "KeyboardProbe",
  }).make({
    init: () => ({ open, pressed: [] }),
    update: {
      ClosedHelp: ($) => $.evolve({ open: false }),
      OpenedHelp: ($) => $.evolve({ open: true }),
      Pressed: ($, { key }) => $.evolve({ pressed: [...$.model.pressed, key] }),
    },
    subscriptions: () => [
      bindShortcuts(REGISTRY, (key) =>
        key === "?" ? Message.OpenedHelp() : Message.Pressed({ key })
      ),
    ],
    view: (h, model) =>
      h.div.children(
        KeyboardHelp(h, {
          onClose: () => Message.ClosedHelp(),
          open: model.open,
          shortcuts: REGISTRY,
        }),
        h.p.class("pressed").children(model.pressed.join(","))
      ),
  });

const testLayer = Layer.merge(TestHost.layer(), TestGlobalEvents.layer);

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(testLayer));

const press = (
  key: string,
  overrides: {
    readonly ctrl?: boolean;
    readonly timeStamp?: number;
  } = {}
) =>
  TestGlobalEvents.fire("document", "keydown", {
    ctrl: false,
    key,
    timeStamp: overrides.timeStamp ?? 0,
    ...overrides,
  });

const helpBinding = <Model, Msg, Events, Props>(
  root: TestHost.TestRoot<Model, Msg, Events, Props>
) => root.get(Locator.className("keyboard-help-list"));

describe("the keyboard layer", () => {
  it.effect("emits one message carrying a declared sequence", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probe(false), {});
        yield* TestHost.settle;
        assert.isTrue(yield* press("g", { timeStamp: 0 }));
        yield* press("m", { timeStamp: 100 });
        yield* TestHost.settle;
        assert.deepEqual(root.model()?.pressed, ["g m"]);
      })
    )
  );

  it.effect("carries the modifiers the declaration names", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probe(false), {});
        yield* TestHost.settle;
        yield* press("k", { ctrl: true });
        yield* TestHost.settle;
        assert.deepEqual(root.model()?.pressed, ["mod k"]);
      })
    )
  );

  it.effect("opens from a declared key and closes through the dialog", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probe(false), {});
        yield* TestHost.settle;
        yield* press("?");
        yield* TestHost.settle;
        assert.equal(root.model()?.open, true);

        const { host } = yield* TestHost.TestHost;
        const tracked = host
          .mounts()
          .find((mount) => mount.mount.name === "TrackDialog");
        assert.isDefined(tracked);
        tracked?.answer({ _tag: "PressedEscape" });
        yield* TestHost.settle;
        assert.equal(root.model()?.open, false);
      })
    )
  );

  it.effect("renders every binding with its description in a dl", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probe(true), {});
        yield* TestHost.settle;
        const list = helpBinding(root);
        assert.equal(list.tag, "dl");
        assert.deepEqual(
          root
            .all(
              Locator.inside(
                Locator.className("keyboard-help-list"),
                Locator.tag("dt")
              )
            )
            .map((term) => Locator.textOf(term)),
          REGISTRY.map((shortcut) => shortcut.key)
        );
        assert.deepEqual(
          root
            .all(
              Locator.inside(
                Locator.className("keyboard-help-list"),
                Locator.tag("dd")
              )
            )
            .map((description) => Locator.textOf(description)),
          REGISTRY.map((shortcut) => shortcut.description)
        );
        assert.isDefined(root.query(Locator.attr("role", "dialog")));
      })
    )
  );
});

describe("the keyboard registry", () => {
  it("rejects a declaration the kit cannot bind", () => {
    assert.throws(
      () => bindShortcuts([{ description: "Nope", key: "km" }], () => 0),
      /cannot bind/u
    );
  });

  it("rejects modifiers without a key", () => {
    assert.throws(
      () => bindShortcuts([{ description: "Nope", key: "ctrl" }], () => 0),
      /no key/u
    );
    assert.throws(
      () => bindShortcuts([{ description: "Nope", key: "" }], () => 0),
      /no key/u
    );
  });

  it("rejects two declarations fighting over one press", () => {
    assert.throws(
      () =>
        bindShortcuts(
          [
            { description: "First", key: "g m" },
            { description: "Second", key: "g m" },
          ],
          () => 0
        ),
      /declared twice/u
    );
  });
});
