// The theme contract: three preferences resolve to the one data-theme
// value the tokens key on, the system read is a value the page wires
// rather than a hidden listener, and the toggle emits the caller's typed
// message so the page advances the follow → light → dark cycle itself.
// Assertions run INSIDE the Effect scope: a TestHost root read after
// Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { ThemeKind, ThemePreference } from "../src/theme/index.ts";
import {
  nextThemePreference,
  readSystemTheme,
  resolveTheme,
  systemThemeQuery,
  themeAttribute,
  themeKinds,
  ThemePreference as ThemePreferenceSchema,
  ThemeToggle,
  themePreferences,
} from "../src/theme/index.ts";

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

// Every (system, preference) pair on its own element: the caller names
// the element and spreads the primitive's attribute onto it.
const StatesProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "ThemeStates",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      themeKinds.flatMap((system: ThemeKind) =>
        themePreferences.map((preference: ThemePreference) =>
          h.div
            .attrs({
              ...themeAttribute(resolveTheme(preference, system)),
              "data-system": system,
              "data-theme-preference": preference,
            })
            .children(`${preference} on ${system}`)
        )
      )
    ),
});

// The toggle owns no state: each press sends one typed message and the
// page's update advances the cycle with nextThemePreference.
const CycleProbe = Html.component({
  message: Schema.Literal("Toggled"),
  model: ThemePreferenceSchema,
  name: "ThemeCycle",
}).make({
  init: () => "follow",
  update: ($) => nextThemePreference($.model),
  view: (h, preference) =>
    h.div.children(
      ThemeToggle(h, { preference, onToggle: "Toggled" }),
      h.span.class("theme-cycle-state").children(preference)
    ),
});

describe("the theme vocabulary", () => {
  it("has the three preferences and the two values the tokens key on", () => {
    assert.deepEqual([...themePreferences], ["follow", "light", "dark"]);
    assert.deepEqual([...themeKinds], ["light", "dark"]);
  });
});

describe("the follow state's preference read", () => {
  it("is one named matchMedia query and one read function", () => {
    assert.equal(systemThemeQuery, "(prefers-color-scheme: dark)");
    assert.equal(readSystemTheme({ matches: true }), "dark");
    assert.equal(readSystemTheme({ matches: false }), "light");
  });

  it("resolves follow to the system and an override to itself", () => {
    assert.equal(
      resolveTheme("follow", readSystemTheme({ matches: true })),
      "dark"
    );
    assert.equal(
      resolveTheme("follow", readSystemTheme({ matches: false })),
      "light"
    );
    assert.equal(resolveTheme("light", "dark"), "light");
    assert.equal(resolveTheme("dark", "light"), "dark");
  });
});

describe("the rendered theme", () => {
  it.effect("puts the resolved data-theme on each caller-named element", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(StatesProbe, {});
        for (const system of themeKinds) {
          for (const preference of themePreferences) {
            const element = root.get(
              Locator.and(
                Locator.attr("data-system", system),
                Locator.attr("data-theme-preference", preference)
              )
            );
            assert.equal(
              element.attrs?.["data-theme"],
              resolveTheme(preference, system)
            );
          }
        }
      })
    )
  );
});

describe("the toggle", () => {
  it.effect("cycles follow → light → dark → follow on typed messages", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(CycleProbe, {});
        assert.equal(root.model(), "follow");

        for (const expected of ["light", "dark", "follow", "light"] as const) {
          Locator.fire(root.get(Locator.tag("button")), "click");
          yield* TestHost.settle;
          assert.equal(root.model(), expected);
          assert.equal(
            Locator.textOf(root.get(Locator.className("theme-cycle-state"))),
            expected
          );
        }
      })
    )
  );
});
