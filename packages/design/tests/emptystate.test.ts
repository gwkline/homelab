// The EmptyState primitive's contract: a status region whose sentence is
// the caller's reason, a decorative icon so the words stay the
// announcement, and one optional action that composes the landed Button.
// No action means the reason alone — never a disabled button pretending.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { EmptyStateOptions } from "../src/emptystate/index.ts";
import { EmptyState } from "../src/emptystate/index.ts";

const Probe = (options: EmptyStateOptions<string>) =>
  Html.component({
    message: Schema.String,
    model: Schema.Finite,
    name: "EmptyStateProbe",
  }).make({
    init: () => 0,
    update: ($) => $.model + 1,
    view: (h, count) =>
      h.div.children(
        EmptyState(h, options),
        h.span.class("click-count").children(String(count))
      ),
  });

const mount = (options: EmptyStateOptions<string>) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(Probe(options), {});
    yield* TestHost.settle;
    return root;
  });

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const classTokens = (node: Locator.Node): readonly string[] =>
  (node.attrs?.class ?? "").split(" ").filter((token) => token !== "");

describe("the EmptyState region", () => {
  it.effect("is a status region carrying the caller's reason sentence", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          icon: "search",
          reason: "No machines match these filters",
        });
        const status = root.get(Locator.attr("role", "status"));
        assert.equal(status.tag, "div");
        assert.equal(Locator.textOf(status), "No machines match these filters");
      })
    )
  );

  it.effect("renders the icon decoratively, outside the announcement", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          icon: "search",
          reason: "No machines match these filters",
        });
        const icon = root.get(Locator.className("icon"));
        assert.equal(icon.attrs?.["aria-hidden"], "true");
        assert.isUndefined(icon.attrs?.["aria-label"]);
        const use = root.get(Locator.tag("use"));
        assert.equal(use.attrs?.href, "#icon-search");
      })
    )
  );
});

describe("the EmptyState action", () => {
  it.effect("composes the landed Button and sends the caller's message", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          action: { label: "Clear filters", onClick: "Clear filters" },
          icon: "search",
          reason: "No machines match these filters",
        });
        const button = root.get(Locator.tag("button"));
        assert.equal(button.tag, "button");
        assert.include(classTokens(button), "button");
        assert.include(Locator.textOf(button), "Clear filters");
        Locator.fire(button, "click");
        yield* TestHost.settle;
        assert.equal(root.model(), 1);
      })
    )
  );

  it.effect("is optional: without one the reason stands alone", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount({
          icon: "server",
          reason: "No metrics source is configured",
        });
        assert.isUndefined(root.query(Locator.tag("button")));
        const status = root.get(Locator.attr("role", "status"));
        assert.equal(Locator.textOf(status), "No metrics source is configured");
      })
    )
  );
});
