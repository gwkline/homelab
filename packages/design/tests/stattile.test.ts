// The StatTile and SummaryStrip contract: one number with its name, the
// value as the caller's formatted text (unit riding it), an absent value
// marked rather than zeroed, the freshness state spoken as its word with
// the status colour only reinforcing it, and the optional trend composed
// from the landed Sparkline. A SummaryStrip keeps the caller's order and
// makes only the tiles that were given an href real anchors.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type {
  StatTileOptions,
  SummaryStripOptions,
} from "../src/stattile/index.ts";
import { StatTile, SummaryStrip } from "../src/stattile/index.ts";

const TileProbe = (options: StatTileOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "StatTileProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(StatTile(h, options)),
  });

const StripProbe = (options: SummaryStripOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "SummaryStripProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(SummaryStrip(h, options)),
  });

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const mountTile = (options: StatTileOptions) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(TileProbe(options), {});
    yield* TestHost.settle;
    return root;
  });

const mountStrip = (options: SummaryStripOptions) =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(StripProbe(options), {});
    yield* TestHost.settle;
    return root;
  });

describe("the StatTile", () => {
  it.effect(
    "reads the label and the caller's formatted value, unit and all",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountTile({
            label: "Requests",
            unit: "req/s",
            value: "1,284",
          });
          assert.equal(
            Locator.textOf(root.get(Locator.className("stat-tile-label"))),
            "Requests"
          );
          assert.equal(
            Locator.textOf(root.get(Locator.className("stat-tile-number"))),
            "1,284"
          );
          assert.equal(
            Locator.textOf(root.get(Locator.className("stat-tile-unit"))),
            "req/s"
          );
          assert.isUndefined(
            root.query(Locator.attr("data-freshness", "live"))
          );
        })
      )
  );

  it.effect("marks an absent value with the dash, never a zero", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountTile({ label: "Errors", value: undefined });
        assert.equal(
          Locator.textOf(root.get(Locator.className("stat-tile-number"))),
          "—"
        );
        assert.notInclude(root.text(), "0");
        assert.isUndefined(root.query(Locator.className("stat-tile-unit")));
      })
    )
  );

  it.effect("treats a blank value as an absence too", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountTile({
          label: "Errors",
          unit: "ops",
          value: "",
        });
        assert.equal(
          Locator.textOf(root.get(Locator.className("stat-tile-number"))),
          "—"
        );
        assert.isUndefined(root.query(Locator.className("stat-tile-unit")));
      })
    )
  );

  it.effect("speaks the freshness state's word with its status colour", () =>
    withHost(
      Effect.gen(function* () {
        const stale = yield* mountTile({
          label: "Queue depth",
          state: "stale",
          value: "42",
        });
        assert.include(stale.text(), "stale");
        const staleBadge = stale.get(Locator.className("status-badge"));
        assert.equal(staleBadge.attrs?.["data-status"], "warn");
        assert.equal(
          stale.get(Locator.attr("data-freshness", "stale")).tag,
          "div"
        );

        const denied = yield* mountTile({
          label: "Secrets",
          state: "denied",
          value: undefined,
        });
        assert.include(denied.text(), "permission denied");
        assert.equal(
          denied.get(Locator.className("status-badge")).attrs?.["data-status"],
          "danger"
        );

        const absent = yield* mountTile({
          label: "Events",
          state: "absent",
          value: undefined,
        });
        assert.include(absent.text(), "no data");
      })
    )
  );

  it.effect("composes the landed Sparkline for a trend", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountTile({
          label: "Requests",
          trend: { _tag: "ok", readings: [2, 3, 5, 7] },
          value: "9",
        });
        const svg = root.get(Locator.tag("svg"));
        assert.equal(
          svg.attrs?.["aria-label"],
          "Requests trend: latest 7, range 2–7"
        );
        assert.equal(svg.attrs?.["data-sparkline-state"], "ok");
        assert.match(root.get(Locator.tag("path")).attrs?.d ?? "", /^M /u);
        assert.lengthOf(root.all(Locator.tag("svg")), 1);
      })
    )
  );

  it.effect("draws no trend when the caller has none", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountTile({ label: "Requests", value: "9" });
        assert.isUndefined(root.query(Locator.tag("svg")));
      })
    )
  );
});

describe("the SummaryStrip", () => {
  it.effect(
    "keeps the caller's order and links only the tiles it was given",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* mountStrip({
            label: "Cluster summary",
            tiles: [
              { href: "#/requests", label: "Requests", value: "1,284" },
              { label: "Uptime", value: "12" },
            ],
          });
          assert.equal(
            root.get(Locator.tag("ul")).attrs?.["aria-label"],
            "Cluster summary"
          );
          assert.deepEqual(
            root
              .all(Locator.className("stat-tile-label"))
              .map((node) => Locator.textOf(node)),
            ["Requests", "Uptime"]
          );
          const links = root.all(Locator.tag("a"));
          assert.lengthOf(links, 1);
          const [link] = links;
          assert.isDefined(link);
          if (link !== undefined) {
            assert.equal(link.attrs?.href, "#/requests");
            assert.include(Locator.textOf(link), "Requests");
          }
          assert.lengthOf(root.all(Locator.className("summary-strip-item")), 2);
        })
      )
  );

  it.effect("leaves an unlinked tile as plain structure", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* mountStrip({
          tiles: [{ label: "Uptime", value: "12" }],
        });
        assert.isUndefined(root.query(Locator.tag("a")));
        const tile = root.get(Locator.className("stat-tile"));
        assert.equal(tile.tag, "div");
        assert.include(root.text(), "Uptime");
      })
    )
  );
});
