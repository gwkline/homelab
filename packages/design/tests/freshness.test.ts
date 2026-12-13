// The Freshness indicator's contract: five honest states, each spoken as
// a word beside the landed status colour (never colour alone); the stale
// boundary is the caller's and strict; and an unknown age is absent, not
// a zero. The ages are caller-supplied data — no test reads a clock.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { FreshnessOptions } from "../src/freshness/index.ts";
import { Freshness, freshnessStateOf } from "../src/freshness/index.ts";

const Probe = (options: FreshnessOptions<never>) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "FreshnessProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(Freshness(h, options)),
  });

const mount = (options: FreshnessOptions<never>) =>
  TestHost.mount(Probe(options), {});

// A page's tick message named in the props: the primitive accepts it but
// never schedules or dispatches it — the age stays exactly as given.
const TickedProbe = (options: FreshnessOptions<"Ticked">) =>
  Html.component({
    message: Schema.Literal("Ticked"),
    model: Schema.Null,
    name: "TickedFreshnessProbe",
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => h.div.children(Freshness(h, options)),
  });

const wordOf = (
  root: Effect.Success<ReturnType<typeof mount>>,
  state: string
): string => {
  const line = root.get(Locator.attr("data-freshness", state));
  return Locator.textOf(line);
};

const statusOf = (
  root: Effect.Success<ReturnType<typeof mount>>,
  state: string
): string | undefined => {
  const pill = root.get(
    Locator.inside(
      Locator.attr("data-freshness", state),
      Locator.className("status")
    )
  );
  return pill.attrs?.["data-status"];
};

describe("the Freshness indicator", () => {
  it.effect("speaks live with its age and the ok colour", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        age: { label: "12s ago", milliseconds: 12_000 },
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(root, "live"), "live");
      assert.include(wordOf(root, "live"), "12s ago");
      assert.equal(statusOf(root, "live"), "ok");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("speaks reconnecting as a warning, never colour alone", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        age: { label: "1m 30s ago", milliseconds: 90_000 },
        staleAfter: 60_000,
        status: "reconnecting",
      });
      assert.include(wordOf(root, "reconnecting"), "reconnecting");
      assert.equal(statusOf(root, "reconnecting"), "warn");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("speaks stale when the caller's age crosses the threshold", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        age: { label: "5m ago", milliseconds: 300_000 },
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(root, "stale"), "stale");
      assert.include(wordOf(root, "stale"), "5m ago");
      assert.equal(statusOf(root, "stale"), "warn");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("speaks denied as danger with the refused word", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        age: { label: "5m ago", milliseconds: 300_000 },
        staleAfter: 60_000,
        status: "denied",
      });
      assert.include(wordOf(root, "denied"), "permission denied");
      assert.equal(statusOf(root, "denied"), "danger");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders a plain absent state when no age is known", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(root, "absent"), "no data");
      assert.equal(statusOf(root, "absent"), "neutral");
      assert.notInclude(root.text(), "0s ago");
      assert.isUndefined(
        root.query(
          Locator.inside(
            Locator.attr("data-freshness", "absent"),
            Locator.className("freshness-age")
          )
        )
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("keeps a degraded source's word when the age is unknown", () =>
    Effect.gen(function* () {
      const root = yield* mount({
        staleAfter: 60_000,
        status: "denied",
      });
      assert.include(wordOf(root, "denied"), "permission denied");
      assert.isUndefined(root.query(Locator.attr("data-freshness", "absent")));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("makes the caller's threshold a strict boundary", () =>
    Effect.gen(function* () {
      const below = yield* mount({
        age: { label: "59s ago", milliseconds: 59_999 },
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(below, "live"), "live");

      const at = yield* mount({
        age: { label: "1m ago", milliseconds: 60_000 },
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(at, "live"), "live");

      const above = yield* mount({
        age: { label: "1m ago", milliseconds: 60_001 },
        staleAfter: 60_000,
        status: "live",
      });
      assert.include(wordOf(above, "stale"), "stale");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("names the page's tick message without touching the age", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        TickedProbe({
          age: { label: "12s ago", milliseconds: 12_000 },
          staleAfter: 60_000,
          status: "live",
          tick: "Ticked",
        }),
        {}
      );
      assert.include(wordOf(root, "live"), "12s ago");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("freshnessStateOf", () => {
  it("derives every state from the source, the age, and the threshold", () => {
    const age = { label: "1m ago", milliseconds: 60_000 };
    assert.equal(freshnessStateOf("live", age, 60_001), "live");
    assert.equal(freshnessStateOf("live", age, 60_000), "live");
    assert.equal(freshnessStateOf("live", age, 59_999), "stale");
    assert.equal(freshnessStateOf("live", undefined, 60_000), "absent");
    assert.equal(
      freshnessStateOf("reconnecting", undefined, 60_000),
      "reconnecting"
    );
    assert.equal(freshnessStateOf("denied", undefined, 60_000), "denied");
  });
});
