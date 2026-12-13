// The StatusBadge and StatusDot contract: one six-word vocabulary, and the
// word is always present — the badge spells it, the dot sits beside the
// caller's label and repeats it in title.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { StatusKind } from "../src/statusbadge/index.ts";
import {
  StatusBadge,
  StatusDot,
  StatusKind as StatusKindSchema,
  statusKinds,
} from "../src/statusbadge/index.ts";

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "StatusProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      statusKinds.map((kind: StatusKind) => StatusBadge(h, kind)),
      statusKinds.map((kind: StatusKind) => StatusDot(h, kind, `dot ${kind}`))
    ),
});

describe("the status vocabulary", () => {
  it("is one literal schema with exactly the six shared kinds", () => {
    assert.deepEqual(
      [...StatusKindSchema.literals],
      ["ok", "warn", "danger", "info", "neutral", "unknown"]
    );
  });
});

describe("the StatusBadge", () => {
  it.effect("renders every kind's word, not colour alone", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      for (const kind of statusKinds) {
        const badge = root.get(
          Locator.and(
            Locator.className("status-badge"),
            Locator.attr("data-status", kind)
          )
        );
        assert.equal(Locator.textOf(badge).trim(), kind);
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});

describe("the StatusDot", () => {
  it.effect("renders every kind with the caller's visible label", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      for (const kind of statusKinds) {
        const dot = root.get(
          Locator.and(
            Locator.className("status"),
            Locator.attr("data-status", kind)
          )
        );
        assert.include(Locator.textOf(dot), `dot ${kind}`);
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("gives the dot a title with the caller's label", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      for (const kind of statusKinds) {
        const dot = root.get(
          Locator.inside(
            Locator.and(
              Locator.className("status"),
              Locator.attr("data-status", kind)
            ),
            Locator.className("status-dot")
          )
        );
        assert.equal(dot.attrs?.title, `dot ${kind}`);
        assert.equal(dot.attrs?.["aria-hidden"], "true");
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
