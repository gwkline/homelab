// The BarList's contract: a real ranked list whose every row says its
// label and value in text, bars scaled from the caller's maximum, a
// status when an entry carries one, and an empty sentence instead of a
// blank box. The bar is never the only place a number appears.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { BarListOptions } from "../src/barlist/index.ts";
import { BarList } from "../src/barlist/index.ts";

const Probe = (options: BarListOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "BarListProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(BarList(h, options)),
  });

const bars = (root: { readonly container: TestHost.TestElement }) =>
  Locator.all(root.container, Locator.className("barlist-bar"));

const widths = (root: { readonly container: TestHost.TestElement }) =>
  bars(root).map((bar) => bar.attrs?.style ?? "");

describe("the BarList", () => {
  it.effect("renders a real list with every label and value in its row", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          empty: "No services.",
          entries: [
            { label: "api", value: 50 },
            { label: "worker", value: 25 },
          ],
          format: (value) => `${value} req/s`,
          label: "Top services",
          maximum: 100,
        }),
        {}
      );
      const list = root.get(Locator.tag("ul"));
      assert.equal(list.attrs?.["aria-label"], "Top services");
      const rows = Locator.all(root.container, Locator.tag("li"));
      assert.equal(rows.length, 2);
      const rowTexts = rows.map((row) => Locator.textOf(row));
      assert.isTrue(
        rowTexts.some(
          (text) => text.includes("api") && text.includes("50 req/s")
        )
      );
      assert.isTrue(
        rowTexts.some(
          (text) => text.includes("worker") && text.includes("25 req/s")
        )
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("scales each bar to its share of the caller's maximum", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          empty: "No services.",
          entries: [
            { label: "api", value: 50 },
            { label: "worker", value: 25 },
            { label: "console", value: 10 },
          ],
          maximum: 100,
        }),
        {}
      );
      assert.deepEqual(widths(root), ["width:50%", "width:25%", "width:10%"]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "fills the row with the longest bar and keeps real numbers when the data exceeds the maximum",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          Probe({
            empty: "No services.",
            entries: [
              { label: "api", value: 150 },
              { label: "worker", value: 120 },
            ],
            maximum: 100,
          }),
          {}
        );
        assert.deepEqual(widths(root), ["width:100%", "width:80%"]);
        assert.include(root.text(), "150");
        assert.include(root.text(), "120");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the caller's empty sentence instead of a blank box", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          empty: "No services have reported usage yet.",
          entries: [],
          maximum: 0,
        }),
        {}
      );
      assert.equal(root.text(), "No services have reported usage yet.");
      assert.isUndefined(root.query(Locator.tag("ul")));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("marks only the bars whose entry carries a status", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          empty: "No services.",
          entries: [
            { label: "api", status: "warn", value: 10 },
            { label: "worker", value: 5 },
          ],
          maximum: 10,
        }),
        {}
      );
      assert.deepEqual(
        bars(root).map((bar) => bar.attrs?.["data-status"]),
        ["warn", undefined]
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
