// The Icon primitive's contract: the sprite carries every icon exactly
// once with Lucide's viewBox and currentColor strokes; an Icon places a
// <use> into it, inherits its size from the text, and hides itself from
// screen readers unless it is labelled.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { IconName } from "../src/icon/icon.ts";
import { Icon, IconSprite } from "../src/icon/icon.ts";
import { lucideIcons } from "../src/icon/lucide.ts";

const Probe = (name: IconName, label?: string, size?: string) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "IconProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(IconSprite(h), Icon(h, { label, name, size })),
  });

describe("the icon sprite", () => {
  it.effect("renders every vendored icon as a symbol exactly once", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe("search"), {});
      for (const name of Object.keys(lucideIcons)) {
        const symbols = Locator.all(
          root.container,
          Locator.attr("id", `icon-${name}`)
        );
        assert.equal(symbols.length, 1, `symbol for ${name}`);
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("symbols carry Lucide's grid and inherit colour", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe("search"), {});
      const symbol = root.get(Locator.attr("id", "icon-search"));
      assert.equal(symbol.attrs?.viewBox, "0 0 24 24");
      assert.equal(symbol.attrs?.stroke, "currentColor");
      assert.equal(symbol.attrs?.fill, "none");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the Icon primitive", () => {
  it.effect("a labelled icon is an image pointing at its symbol", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe("search", "Search"), {});
      const svg = root.get(Locator.attr("role", "img"));
      assert.equal(svg.attrs?.["aria-label"], "Search");
      assert.isUndefined(svg.attrs?.["aria-hidden"]);
      const use = root.get(Locator.tag("use"));
      assert.equal(use.attrs?.href, "#icon-search");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("a decorative icon is hidden and inherits the text size", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe("server"), {});
      const svg = root.get(Locator.className("icon"));
      assert.equal(svg.attrs?.["aria-hidden"], "true");
      assert.isUndefined(svg.attrs?.role);
      assert.equal(svg.attrs?.width, "1em");
      assert.equal(svg.attrs?.height, "1em");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("an explicit size overrides the inherited one", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe("cpu", undefined, "16px"), {});
      const svg = root.get(Locator.className("icon"));
      assert.equal(svg.attrs?.width, "16px");
      assert.equal(svg.attrs?.height, "16px");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
