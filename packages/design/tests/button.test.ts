// The Button primitive's contract: a real button element, the variant and
// size classes it advertises, a disabled HTML attribute, a loading state
// that stays busy instead of claiming disabled and drops the click, and
// one decorative icon whose label carries the meaning.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { ButtonOptions } from "../src/button/index.ts";
import { Button, buttonSizes, buttonVariants } from "../src/button/index.ts";

// The probe owns the click counter, so a click that reaches the button
// shows up as model data rather than as a DOM side effect.
const Probe = (options: Omit<ButtonOptions<string>, "onClick">) =>
  Html.component({
    message: Schema.Literal("Clicked"),
    model: Schema.Finite,
    name: "ButtonProbe",
  }).make({
    init: () => 0,
    update: ($) => $.model + 1,
    view: (h, count) =>
      h.div.children(
        Button(h, { ...options, onClick: "Clicked" }),
        h.span.class("click-count").children(String(count))
      ),
  });

const mountButton = (options: Omit<ButtonOptions<string>, "onClick">) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(Probe(options), {});
    yield* TestHost.settle;
    return root;
  });

const classTokens = (node: Locator.Node): readonly string[] =>
  (node.attrs?.class ?? "").split(" ").filter((token) => token !== "");

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

describe("the Button element", () => {
  it.effect("is a real button, not a div, and defaults to type=button", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ label: "Save" });
        const button = root.get(Locator.tag("button"));
        assert.equal(button.tag, "button");
        assert.equal(button.attrs?.type, "button");
        assert.include(classTokens(button), "button");
        assert.include(classTokens(button), "button-secondary");
        assert.include(classTokens(button), "button-md");
      })
    )
  );

  it.effect("a caller can ask for a submit button", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ label: "Save", type: "submit" });
        const button = root.get(Locator.tag("button"));
        assert.equal(button.attrs?.type, "submit");
      })
    )
  );

  it.effect("an enabled button sends the caller's message", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ label: "Save" });
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        assert.equal(root.model(), 1);
      })
    )
  );
});

describe("the Button variants and sizes", () => {
  for (const variant of buttonVariants) {
    it.effect(`the ${variant} variant carries its class`, () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountButton({ label: "Save", variant });
          const button = root.get(Locator.tag("button"));
          assert.include(classTokens(button), `button-${variant}`);
        })
      )
    );
  }

  for (const size of buttonSizes) {
    it.effect(`the ${size} size carries its class`, () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountButton({ label: "Save", size });
          const button = root.get(Locator.tag("button"));
          assert.include(classTokens(button), `button-${size}`);
        })
      )
    );
  }
});

describe("the Button disabled state", () => {
  it.effect("uses the HTML attribute and does not act", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ label: "Save", disabled: true });
        const button = root.get(Locator.tag("button"));
        assert.isDefined(button.attrs?.disabled);
        assert.isUndefined(button.attrs?.["aria-busy"]);
        assert.throws(() => Locator.fire(button, "click"));
        assert.equal(root.model(), 0);
      })
    )
  );
});

describe("the Button loading state", () => {
  it.effect("keeps the label, stays busy, and drops the click", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ label: "Save", loading: true });
        const button = root.get(Locator.tag("button"));
        assert.equal(button.attrs?.["aria-busy"], "true");
        assert.isUndefined(button.attrs?.disabled);
        assert.include(classTokens(button), "button-loading");
        assert.include(Locator.textOf(button), "Save");
        const spinner = root.get(Locator.className("button-spinner"));
        assert.equal(spinner.attrs?.["aria-hidden"], "true");
        assert.throws(() => Locator.fire(button, "click"));
        assert.equal(root.model(), 0);
      })
    )
  );
});

describe("the Button icon slot", () => {
  it.effect("renders the icon decoratively before the label", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountButton({ icon: "search", label: "Search" });
        const button = root.get(Locator.tag("button"));
        const icon = root.get(Locator.className("icon"));
        assert.equal(icon.attrs?.["aria-hidden"], "true");
        assert.isUndefined(icon.attrs?.["aria-label"]);
        const use = root.get(Locator.tag("use"));
        assert.equal(use.attrs?.href, "#icon-search");
        assert.include(Locator.textOf(button), "Search");
      })
    )
  );
});
