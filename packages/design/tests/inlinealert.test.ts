// The InlineAlert and Banner contract (DS-27): both shapes share one status
// vocabulary and always spell the word, the caller's full reason survives
// intact, the aria role follows the caller's marking of new versus standing
// information, and the banner's one action composes the landed Button. A
// dismissal travels to the page as a typed message — the primitive keeps no
// state. Assertions run INSIDE the Effect scope: a TestHost root read after
// Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import {
  Banner,
  InlineAlert,
  InlineAlertRole,
  inlineAlertRoles,
} from "../src/inlinealert/index.ts";

const REASON =
  "VictoriaMetrics is unreachable — usage panels show no data since 14:02.";

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

// A stateless specimen: the view is the whole contract under test.
const WordProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "InlineAlertWord",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => InlineAlert(h, { kind: "danger", reason: REASON }),
});

const StandingProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "InlineAlertStanding",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => InlineAlert(h, { kind: "warn", reason: REASON }),
});

const FreshProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "InlineAlertFresh",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => InlineAlert(h, { kind: "warn", reason: REASON, role: "alert" }),
});

const DismissProbe = Html.component({
  message: Schema.Literal("Dismissed"),
  model: Schema.Finite,
  name: "DismissProbe",
}).make({
  init: () => 0,
  update: ($) => $.model + 1,
  view: (h, count) =>
    h.div.children(
      InlineAlert(h, {
        kind: "info",
        onDismiss: "Dismissed",
        reason: "The deployment feed is catching up.",
      }),
      h.span.class("dismiss-count").children(String(count))
    ),
});

const BannerActionProbe = Html.component({
  message: Schema.String,
  model: Schema.Null,
  name: "BannerActionProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    Banner(h, {
      action: { label: "Recheck", onClick: "Recheck" },
      kind: "danger",
      reason: REASON,
    }),
});

const BannerQuietProbe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "BannerQuietProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) => Banner(h, { kind: "warn", reason: REASON }),
});

describe("the inline alert vocabulary", () => {
  it("has exactly the two aria roles, declared as literals", () => {
    assert.deepEqual([...inlineAlertRoles], ["alert", "status"]);
    assert.deepEqual([...InlineAlertRole.literals], ["alert", "status"]);
  });
});

describe("the InlineAlert", () => {
  it.effect("renders the status word and the caller's whole sentence", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(WordProbe, {});
        const alert = root.get(Locator.className("inline-alert"));
        assert.include(Locator.textOf(alert), "danger");
        assert.include(Locator.textOf(alert), REASON);
      })
    )
  );

  it.effect("marks a new fact as an alert and standing news as status", () =>
    withHost(
      Effect.gen(function* () {
        const standing = yield* TestHost.mount(StandingProbe, {});
        assert.equal(
          standing.get(Locator.className("inline-alert")).attrs?.role,
          "status"
        );

        const fresh = yield* TestHost.mount(FreshProbe, {});
        assert.equal(
          fresh.get(Locator.className("inline-alert")).attrs?.role,
          "alert"
        );
      })
    )
  );

  it.effect("sends the caller's typed dismissal message", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(DismissProbe, {});
        assert.equal(root.model(), 0);
        Locator.fire(root.get(Locator.tag("button")), "click");
        yield* TestHost.settle;
        assert.equal(root.model(), 1);
      })
    )
  );
});

describe("the Banner", () => {
  it.effect("composes Button for its one action", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(BannerActionProbe, {});
        const banner = root.get(Locator.className("banner"));
        assert.include(Locator.textOf(banner), "danger");
        assert.include(Locator.textOf(banner), REASON);
        const button = root.get(
          Locator.inside(Locator.className("banner"), Locator.tag("button"))
        );
        assert.equal(button.tag, "button");
        assert.equal(Locator.textOf(button), "Recheck");
        assert.include(button.attrs?.class ?? "", "button-secondary");
      })
    )
  );

  it.effect("renders no control when the caller supplies neither action", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(BannerQuietProbe, {});
        assert.isUndefined(
          root.query(
            Locator.inside(Locator.className("banner"), Locator.tag("button"))
          )
        );
      })
    )
  );
});
