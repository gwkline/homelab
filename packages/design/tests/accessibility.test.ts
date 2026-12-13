// The accessibility utilities' contract: the skip link is a real anchor to
// the main landmark that stays out of sight until focus, the visually-hidden
// text is in the DOM while its glyphs are clipped, the roving helper answers
// where focus goes without touching the DOM, and the shared ring stays on
// :focus-visible so a pointer press cannot remove it from a keyboard return.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import {
  focusRingClass,
  nextIndex,
  SkipLink,
  VisuallyHidden,
  visuallyHiddenClass,
} from "../src/accessibility/index.ts";

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "AccessibilityProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      SkipLink(h),
      h.p.children(
        "Machines ready ",
        VisuallyHidden(h, { children: "12 of 12" })
      )
    ),
});

const ShownProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "ShownSkipLinkProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    SkipLink(h, {
      defaultShown: true,
      label: "Jump to the content",
      target: "#content",
    }),
});

const baseCss = readFileSync(
  new URL("../src/base.css", import.meta.url),
  "utf-8"
);

const rule = (selector: string): string => {
  const start = baseCss.indexOf(`${selector} {`);
  if (start === -1) {
    return "";
  }
  return baseCss.slice(start, baseCss.indexOf("}", start));
};

describe("the skip link", () => {
  it.effect("is a real anchor to the main landmark, hidden until focus", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const link = root.get(Locator.tag("a"));
      assert.equal(link.attrs?.href, "#main");
      assert.include(link.attrs?.class ?? "", "skip-link");
      assert.equal(Locator.textOf(link), "Skip to main content");
      assert.isUndefined(link.attrs?.["data-shown"]);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("takes its target and label, and can show the focus face", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(ShownProbe, {});
      const link = root.get(Locator.tag("a"));
      assert.equal(link.attrs?.href, "#content");
      assert.equal(Locator.textOf(link), "Jump to the content");
      assert.equal(link.attrs?.["data-shown"], "");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("rests off screen and returns on focus", () =>
    Effect.sync(() => {
      const resting = rule(".skip-link");
      assert.include(resting, "position: absolute");
      assert.include(
        resting,
        "transform: translateY(calc(-1 * (100% + var(--s2))))"
      );
      assert.include(rule(".skip-link:focus"), "transform: translateY(0)");
      assert.include(
        rule(".skip-link:focus-visible"),
        "transform: translateY(0)"
      );
    })
  );
});

describe("the visually hidden text", () => {
  it.effect("stays in the DOM under the shell's existing sr-only class", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const hidden = root.get(Locator.className(visuallyHiddenClass));
      assert.equal(hidden.tag, "span");
      assert.equal(Locator.textOf(hidden), "12 of 12");
      assert.include(Locator.textOf(root.get(Locator.tag("p"))), "12 of 12");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("clips the text without leaving the layout", () =>
    Effect.sync(() => {
      const hidden = rule(".sr-only");
      assert.include(hidden, "position: absolute");
      assert.include(hidden, "clip: rect(0 0 0 0)");
    })
  );
});

describe("the roving tabindex helper", () => {
  it.effect("moves with the arrows and wraps at the ends", () =>
    Effect.sync(() => {
      assert.equal(
        nextIndex({
          at: 1,
          key: "ArrowRight",
          last: 2,
          orientation: "horizontal",
        }),
        2
      );
      assert.equal(
        nextIndex({
          at: 1,
          key: "ArrowLeft",
          last: 2,
          orientation: "horizontal",
        }),
        0
      );
      assert.equal(
        nextIndex({
          at: 2,
          key: "ArrowRight",
          last: 2,
          orientation: "horizontal",
        }),
        0
      );
      assert.equal(
        nextIndex({
          at: 0,
          key: "ArrowLeft",
          last: 2,
          orientation: "horizontal",
        }),
        2
      );
    })
  );

  it.effect("honours Home and End, vertical lists, and no wrapping", () =>
    Effect.sync(() => {
      assert.equal(nextIndex({ at: 1, key: "Home", last: 4 }), 0);
      assert.equal(nextIndex({ at: 1, key: "End", last: 4 }), 4);
      assert.equal(
        nextIndex({
          at: 1,
          key: "ArrowDown",
          last: 2,
          orientation: "vertical",
        }),
        2
      );
      assert.equal(
        nextIndex({
          at: 2,
          key: "ArrowDown",
          last: 2,
          loop: "none",
          orientation: "vertical",
        }),
        2
      );
    })
  );

  it.effect("returns -1 for an empty list and undefined for another key", () =>
    Effect.sync(() => {
      assert.equal(
        nextIndex({
          at: -1,
          key: "ArrowRight",
          last: -1,
          orientation: "horizontal",
        }),
        -1
      );
      assert.isUndefined(nextIndex({ at: 1, key: "a", last: 2 }));
    })
  );
});

describe("the focus ring", () => {
  it.effect("is the shared :focus-visible rule, never plain :focus", () =>
    Effect.sync(() => {
      const ring = rule(":focus-visible");
      assert.include(ring, "outline: 2px solid var(--accent)");
      assert.include(ring, "outline-offset: 2px");
      assert.include(
        rule(`.${focusRingClass}:focus-visible`),
        "outline: 2px solid var(--accent)"
      );
    })
  );
});
