// The Skeleton's contract: the region announces "loading" with the
// caller's words, and every placeholder is a hidden shape sized by the
// same tokens as the content it replaces. Motion is a token-driven pulse
// that the shell's reduced-motion path removes, leaving the shapes to
// carry the meaning on their own.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import {
  SkeletonChart,
  SkeletonRows,
  SkeletonText,
} from "../src/skeleton/index.ts";

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "SkeletonProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      SkeletonText(h, { label: "Loading machines", lines: 3 }),
      SkeletonRows(h, {
        columns: 4,
        label: "Loading table",
        rows: 2,
      }),
      SkeletonChart(h, { label: "Loading chart" })
    ),
});

const mountProbe = () => TestHost.mount(Probe, {});

const kinds = (root: TestHost.TestElement) =>
  Locator.all(root, Locator.attr("aria-hidden", "true")).map(
    (shape) => shape.attrs?.["data-skeleton"] ?? ""
  );

describe("the Skeleton regions", () => {
  it.effect("announce loading with the caller's words, and only once", () =>
    Effect.gen(function* () {
      const root = yield* mountProbe();
      const containers = Locator.all(
        root.container,
        Locator.attr("aria-busy", "true")
      );
      assert.equal(containers.length, 3);
      assert.deepEqual(
        containers.map((container) => container.attrs?.["aria-label"]),
        ["Loading machines", "Loading table", "Loading chart"]
      );
      for (const container of containers) {
        assert.equal(container.attrs?.role, "status");
        assert.isUndefined(container.attrs?.["aria-hidden"]);
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("hide every shape from assistive technology", () =>
    Effect.gen(function* () {
      const root = yield* mountProbe();
      const rootKinds = kinds(root.container);
      assert.equal(rootKinds.filter((kind) => kind === "line").length, 3);
      assert.equal(rootKinds.filter((kind) => kind === "row").length, 2);
      assert.equal(rootKinds.filter((kind) => kind === "cell").length, 8);
      assert.equal(rootKinds.filter((kind) => kind === "chart").length, 1);
      for (const shape of Locator.all(
        root.container,
        Locator.attr("aria-hidden", "true")
      )) {
        assert.equal(shape.attrs?.["aria-hidden"], "true");
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("draw a paragraph whose last line is short", () =>
    Effect.gen(function* () {
      const root = yield* mountProbe();
      const text = root.get(Locator.attr("aria-label", "Loading machines"));
      const lines = Locator.all(text, Locator.attr("data-skeleton", "line"));
      assert.equal(lines.length, 3);
      assert.include(lines.at(-1)?.attrs?.class ?? "", "skeleton-line-short");
      for (const line of lines.slice(0, -1)) {
        assert.notInclude(line.attrs?.class ?? "", "skeleton-line-short");
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("repeat a filled row shape for a table", () =>
    Effect.gen(function* () {
      const root = yield* mountProbe();
      const table = root.get(Locator.attr("aria-label", "Loading table"));
      const rows = Locator.all(table, Locator.attr("data-skeleton", "row"));
      assert.equal(rows.length, 2);
      for (const row of rows) {
        assert.equal(
          Locator.all(row, Locator.attr("data-skeleton", "cell")).length,
          4
        );
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("paint no words of its own", () =>
    Effect.gen(function* () {
      const root = yield* mountProbe();
      for (const container of Locator.all(
        root.container,
        Locator.attr("aria-busy", "true")
      )) {
        assert.equal(Locator.textOf(container), "");
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

const skeletonCss = readFileSync(
  new URL("../src/skeleton/skeleton.css", import.meta.url),
  "utf-8"
);

const rule = (selector: string): string => {
  const start = skeletonCss.indexOf(`${selector} {`);
  if (start === -1) {
    return "";
  }
  return skeletonCss.slice(start, skeletonCss.indexOf("}", start));
};

describe("the Skeleton stylesheet", () => {
  it("sizes each shape from the tokens of the content it replaces", () => {
    assert.include(rule(".skeleton"), "var(--s2)");
    assert.include(rule(".skeleton-line"), "var(--text-md-line)");
    assert.include(rule(".skeleton-row"), "var(--table-row)");
    assert.include(rule(".skeleton-chart"), "var(--s12)");
  });

  it("takes its motion from the shell's token and stops under reduced motion", () => {
    assert.include(rule(".skeleton-shape"), "var(--dur-base)");
    assert.match(
      skeletonCss,
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/u
    );
  });
});
