import { it } from "@effect/vitest";
import { StatusSummaryRow } from "@homelab/design/Status";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert } from "vitest";

const rows = [
  ["Ready", "Ready", "ok"],
  ["Pod phase", "Pending", "warn"],
  ["Pod phase", "Failed", "danger"],
  ["Pod phase", "Unknown", "unknown"],
  ["Pod phase", "Draining", "unknown"],
] as const;

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "StatusSummaryProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      ...rows.map(([label, status, kind]) =>
        StatusSummaryRow(h, kind, `${label}: ${status}`)
      )
    ),
});

it.effect(
  "renders distinct typed summary tones and preserves unknown labels",
  () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      yield* TestHost.settle;
      const expected: readonly (readonly [string, string])[] = [
        ["Ready", "ok"],
        ["Pending", "warn"],
        ["Failed", "danger"],
        ["Unknown", "unknown"],
        ["Draining", "unknown"],
      ];
      for (const [status, tone] of expected) {
        const badge = Locator.all(
          root.container,
          Locator.attr("data-status", tone)
        ).find((candidate) => Locator.textOf(candidate).includes(status));
        assert.include(
          badge === undefined ? "" : Locator.textOf(badge),
          status
        );
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
);
