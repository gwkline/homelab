// The toast primitive's contract: the live region is mounted before any
// toast, so an arrival is announced; politeness follows the kind with
// danger the only assertive one; each toast carries its status word and a
// labelled dismiss control; and dismissal travels through the model by the
// caller's id, never the rendered position the newest-first stack uses.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import { StatusKind, statusKinds } from "../src/statusbadge/index.ts";
import type { ToastItem } from "../src/toast/index.ts";
import { ToastStack } from "../src/toast/index.ts";

const ToastMessage = UiSchema.TaggedEnum({
  Dismissed: { id: Schema.String },
});

const ToastSchema = Schema.Struct({
  id: Schema.String,
  kind: StatusKind,
  message: Schema.String,
});

// The probe owns the list, so a dismissal shows up as model data rather
// than as a DOM side effect the primitive performed itself.
const probe = (initial: readonly ToastItem[]) =>
  Html.component({
    message: ToastMessage,
    model: Schema.Struct({ toasts: Schema.Array(ToastSchema) }),
    name: "ToastProbe",
  }).make({
    init: () => ({ toasts: initial }),
    update: {
      Dismissed: ($, { id }) =>
        $.evolve({
          toasts: $.model.toasts.filter((toast) => toast.id !== id),
        }),
    },
    view: (h, model) =>
      h.div.children(
        ToastStack(h, {
          onDismiss: (id) => ToastMessage.Dismissed({ id }),
          toasts: model.toasts,
        }),
        h.p.class("remaining").children(String(model.toasts.length))
      ),
  });

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

const region = <Model, Msg, Events, Props>(
  root: TestHost.TestRoot<Model, Msg, Events, Props>
) => root.get(Locator.className("toast-region"));

describe("the toast live region", () => {
  it.effect("is mounted, polite and empty before any toast arrives", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(probe([]), {});
        const live = region(root);
        assert.equal(live.attrs?.["aria-live"], "polite");
        assert.equal(Locator.textOf(live), "");
        assert.equal(root.all(Locator.className("toast")).length, 0);
      })
    )
  );

  it.effect("is polite for every kind but danger", () =>
    withHost(
      Effect.gen(function* () {
        for (const kind of statusKinds) {
          const root = yield* TestHost.mount(
            probe([{ id: kind, kind, message: "A message." }]),
            {}
          );
          const live = region(root);
          const expected = kind === "danger" ? "assertive" : "polite";
          assert.equal(live.attrs?.["aria-live"], expected, kind);
        }
      })
    )
  );
});

describe("the toast stack", () => {
  it.effect("renders newest first and spells each toast's status word", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          probe([
            { id: "old", kind: "ok", message: "First." },
            { id: "new", kind: "warn", message: "Second." },
          ]),
          {}
        );
        const toasts = root.all(Locator.className("toast"));
        assert.equal(toasts.length, 2);
        assert.equal(toasts[0]?.attrs?.["data-toast-id"], "new");
        assert.equal(toasts[1]?.attrs?.["data-toast-id"], "old");
        assert.include(Locator.textOf(toasts[0] ?? root.container), "warn");
        assert.include(Locator.textOf(toasts[1] ?? root.container), "ok");
      })
    )
  );

  it.effect("gives each toast a labelled dismiss control", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          probe([{ id: "saved", kind: "ok", message: "Deployment saved." }]),
          {}
        );
        const dismiss = root.get(
          Locator.inside(
            Locator.attr("data-toast-id", "saved"),
            Locator.tag("button")
          )
        );
        assert.equal(dismiss.tag, "button");
        assert.equal(dismiss.attrs?.type, "button");
        assert.equal(Locator.textOf(dismiss), "Dismiss");
        assert.include(
          Locator.textOf(root.get(Locator.attr("data-toast-id", "saved"))),
          "Deployment saved."
        );
      })
    )
  );

  it.effect("dismissal removes the toast by its id, not its position", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          probe([
            { id: "old", kind: "ok", message: "First." },
            { id: "new", kind: "warn", message: "Second." },
          ]),
          {}
        );
        assert.equal(root.model()?.toasts.length, 2);
        Locator.fire(
          root.get(
            Locator.inside(
              Locator.attr("data-toast-id", "new"),
              Locator.tag("button")
            )
          ),
          "click"
        );
        yield* TestHost.settle;
        assert.deepEqual(
          root.model()?.toasts.map((toast) => toast.id),
          ["old"]
        );
        assert.isUndefined(root.query(Locator.attr("data-toast-id", "new")));
      })
    )
  );
});
