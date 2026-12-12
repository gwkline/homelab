// The Tabs primitive's contract: one tablist of real buttons, `aria-selected`
// on the single active one, arrow-key roving focus between them, and only the
// active panel drawn, labelled by its tab and pointed at from it. The active
// value is the probe's model, so a click is one message through the caller's
// update path — the primitive never navigates by itself.
import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Tabs } from "../src/tabs/index.ts";

const Message = UiSchema.TaggedEnum({
  Selected: { value: Schema.String },
});

const Probe = Html.component({
  message: Message,
  model: Schema.Struct({ active: Schema.String }),
  name: "TabsProbe",
}).make({
  init: () => ({ active: "overview" }),
  update: { Selected: ($, { value }) => $.set({ active: value }) },
  view: (h, model) =>
    Tabs(h, {
      active: model.active,
      onSelect: (value) => Message.Selected({ value }),
      tabs: [
        {
          content: h.p.children("Overview panel"),
          label: "Overview",
          value: "overview",
        },
        {
          content: h.p.children("Projects panel"),
          label: "Projects",
          value: "projects",
        },
        {
          content: h.p.children("Billing panel"),
          disabled: true,
          label: "Billing",
          value: "billing",
        },
      ],
    }),
});

type Root = TestHost.TestRoot<
  { readonly active: string },
  typeof Message.Type,
  never
>;

// The kit moves focus with an HTML command; on the test host that command
// needs a host, and this one records nothing because the test host has no
// real element to focus.
const HtmlHost = Layer.succeed(Html.Host, {
  blur: () => {},
  focus: () => {},
  measure: () => ({
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    x: 0,
    y: 0,
  }),
  requestSubmit: () => false,
  scrollIntoView: () => {},
  select: () => {},
  showPicker: () => false,
});

const tabOf = (root: Root, label: string) =>
  root.get(
    Locator.inside(
      Locator.attr("role", "tablist"),
      Locator.text(label, { exact: true })
    )
  );

// A panel leaving a transition stays mounted and inert until the browser
// finishes it; the drawn one is the one that is not inert.
const panelOf = (root: Root) =>
  root.get(
    Locator.and(
      Locator.attr("role", "tabpanel"),
      Locator.not(Locator.attr("inert"))
    )
  );

const mount = Effect.gen(function* () {
  const root = yield* TestHost.mount(Probe, {});
  yield* TestHost.settle;
  return root;
});

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(TestHost.layer(), HtmlHost))
  );

describe("the tablist", () => {
  it.effect("has one selected tab of real buttons and one labelled panel", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount;
        const tablist = root.get(Locator.attr("role", "tablist"));
        assert.equal(tablist.tag, "div");

        const tabs = root.all(Locator.attr("role", "tab"));
        assert.lengthOf(tabs, 3);
        for (const tab of tabs) {
          assert.equal(tab.tag, "button");
          assert.equal(tab.attrs?.type, "button");
        }

        const selected = root.all(Locator.attr("aria-selected", "true"));
        assert.lengthOf(selected, 1);
        assert.equal(tabOf(root, "Overview").attrs?.["aria-selected"], "true");
        assert.equal(tabOf(root, "Projects").attrs?.["aria-selected"], "false");

        const panel = panelOf(root);
        assert.equal(panel.attrs?.role, "tabpanel");
        assert.equal(
          panel.attrs?.["aria-labelledby"],
          tabOf(root, "Overview").attrs?.id
        );
        assert.include(Locator.textOf(panel), "Overview panel");
      })
    )
  );

  it.effect("points each drawn tab at the panel it shows", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount;
        const panel = panelOf(root);
        assert.equal(
          tabOf(root, "Overview").attrs?.["aria-controls"],
          panel.attrs?.id
        );
      })
    )
  );
});

describe("the selection", () => {
  it.effect("a click moves the active value through the caller's model", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount;
        Locator.fire(tabOf(root, "Projects"), "click");
        yield* TestHost.settle;

        assert.equal(root.model()?.active, "projects");
        assert.equal(tabOf(root, "Projects").attrs?.["aria-selected"], "true");
        assert.equal(tabOf(root, "Overview").attrs?.["aria-selected"], "false");

        const panel = panelOf(root);
        assert.include(Locator.textOf(panel), "Projects panel");
        assert.equal(
          panel.attrs?.["aria-labelledby"],
          tabOf(root, "Projects").attrs?.id
        );
        assert.equal(
          tabOf(root, "Projects").attrs?.["aria-controls"],
          panel.attrs?.id
        );
      })
    )
  );

  it.effect("a disabled tab never selects", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount;
        assert.equal(tabOf(root, "Billing").attrs?.["aria-disabled"], "true");
        Locator.fire(tabOf(root, "Billing"), "click");
        yield* TestHost.settle;

        assert.equal(root.model()?.active, "overview");
        assert.equal(tabOf(root, "Billing").attrs?.["aria-selected"], "false");
      })
    )
  );
});

describe("the roving focus", () => {
  it.effect("keeps one tab in the tab order and moves it with the arrows", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mount;
        assert.equal(tabOf(root, "Overview").attrs?.tabindex, "0");
        assert.equal(tabOf(root, "Projects").attrs?.tabindex, "-1");

        Locator.fire(tabOf(root, "Overview"), "keydown", {
          key: "ArrowRight",
        });
        yield* TestHost.settle;

        assert.equal(tabOf(root, "Projects").attrs?.tabindex, "0");
        assert.equal(tabOf(root, "Overview").attrs?.tabindex, "-1");
        // Focus moved; the caller's selection did not change on its own.
        assert.equal(root.model()?.active, "overview");
        assert.equal(tabOf(root, "Overview").attrs?.["aria-selected"], "true");
      })
    )
  );
});
