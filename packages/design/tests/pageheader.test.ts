// The PageHeader contract: one h1 per page, a caller-supplied breadcrumb
// trail marked up as a labelled nav with the current page as the last
// item, and status/action slots that render exactly the caller's
// fragments — an absent slot leaves nothing behind.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { PageHeader } from "../src/pageheader/index.ts";

const FullProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "PageHeaderProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    PageHeader(h, {
      actions: [
        h.button.attrs({ type: "button" }).children("Refresh"),
        h.button.attrs({ type: "button" }).children("Open"),
      ],
      breadcrumbs: [
        { href: "#/machines", label: "Machines" },
        { label: "node-a" },
      ],
      status: h.span.class("freshness").children("live"),
      title: "node-a",
    }),
});

const BareProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "BarePageHeaderProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => PageHeader(h, { title: "Overview" }),
});

describe("the PageHeader", () => {
  it.effect("renders the page's only h1 from the title", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(FullProbe, {});
      assert.equal(Locator.all(root.container, Locator.tag("h1")).length, 1);
      const title = root.get(Locator.tag("h1"));
      assert.equal(Locator.textOf(title), "node-a");
      assert.include(title.attrs?.class ?? "", "page-title");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("is a breadcrumb nav whose last crumb is the current page", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(FullProbe, {});
      const nav = root.get(Locator.tag("nav"));
      assert.equal(nav.attrs?.["aria-label"], "Breadcrumb");
      const list = root.get(
        Locator.inside(Locator.tag("nav"), Locator.tag("ol"))
      );
      const crumbs = Locator.all(list, Locator.className("pageheader-crumb"));
      assert.deepEqual(
        crumbs.map((crumb) => Locator.textOf(crumb)),
        ["Machines", "node-a"]
      );
      assert.deepEqual(
        crumbs.map((crumb) => crumb.attrs?.["aria-current"]),
        [undefined, "page"]
      );
      const links = Locator.all(nav, Locator.tag("a"));
      assert.deepEqual(
        links.map((link) => link.attrs?.href),
        ["#/machines"]
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the status and action fragments the caller gave", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(FullProbe, {});
      assert.include(root.text(), "live");
      const buttons = Locator.all(root.container, Locator.tag("button"));
      assert.deepEqual(
        buttons.map((button) => Locator.textOf(button)),
        ["Refresh", "Open"]
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders nothing for the absent trail and slots", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(BareProbe, {});
      assert.isUndefined(root.query(Locator.tag("nav")));
      assert.isUndefined(root.query(Locator.className("pageheader-slots")));
      assert.equal(root.text().trim(), "Overview");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
