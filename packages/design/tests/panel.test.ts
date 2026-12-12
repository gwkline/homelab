import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { Card, Panel, SectionHeader } from "../src/panel.ts";

const PanelProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "PanelProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    Panel(h, {
      actions: h.button.attrs({ type: "button" }).children("Details"),
      children: h.p.children("two machines"),
      status: h.span.children("healthy"),
      title: "Machines",
    }),
});

const BarePanelProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "BarePanelProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    Panel(h, { children: h.p.children("nothing to show"), title: "Empty" }),
});

const CardProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "CardProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => Card(h, { children: h.p.children("tiled"), title: "Card" }),
});

const BareCardProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "BareCardProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => Card(h, { children: h.p.children("untitled") }),
});

const HeaderProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "HeaderProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    SectionHeader(h, {
      actions: h.span.children("actions"),
      status: h.span.children("status"),
      title: "Section",
    }),
});

const BareHeaderProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "BareHeaderProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => SectionHeader(h, { title: "Section" }),
});

describe("the Panel", () => {
  it.effect("is a section named by its title", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(PanelProbe, {});
      const section = root.get(Locator.tag("section"));
      assert.equal(section.attrs?.["aria-label"], "Machines");
      const title = root.get(Locator.className("panel-title"));
      assert.equal(title.tag, "h2");
      assert.equal(Locator.textOf(title), "Machines");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the status and action slots the caller gave", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(PanelProbe, {});
      assert.include(root.text(), "two machines");
      assert.include(root.text(), "healthy");
      const action = root.get(Locator.tag("button"));
      assert.equal(Locator.textOf(action), "Details");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("omits the optional slots when the caller gives none", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(BarePanelProbe, {});
      assert.equal(
        Locator.all(root.container, Locator.tag("button")).length,
        0
      );
      assert.include(root.text(), "nothing to show");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the Card", () => {
  it.effect("is an article carrying the panel surface", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(CardProbe, {});
      const card = root.get(Locator.tag("article"));
      assert.equal(card.attrs?.["aria-label"], "Card");
      assert.equal(root.get(Locator.className("panel")), card);
      assert.include(root.text(), "tiled");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("stays a plain group when it has no title", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(BareCardProbe, {});
      const card = root.get(Locator.tag("article"));
      assert.isUndefined(card.attrs?.["aria-label"]);
      assert.equal(Locator.all(root.container, Locator.tag("h2")).length, 0);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the SectionHeader", () => {
  it.effect("is the strip with a title and the caller's slots", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(HeaderProbe, {});
      const header = root.get(Locator.className("panel-header"));
      const title = root.get(Locator.className("panel-title"));
      assert.equal(title.tag, "h2");
      assert.include(Locator.textOf(header), "Section");
      assert.include(Locator.textOf(header), "status");
      assert.include(Locator.textOf(header), "actions");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders only its title when no slots are given", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(BareHeaderProbe, {});
      assert.equal(root.text().trim(), "Section");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
