// The Dialog contract: the kit owns the modal layer and the focus trap, and
// this primitive reports every close as a typed request the page decides on.
// A ConfirmDialog makes a destructive action cost the exact name it is about:
// the action stays disabled and the mismatch is said in words, never silently
// refused.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { DialogCloseReason } from "../src/dialog/index.ts";
import {
  Dialog,
  DialogCloseReason as DialogCloseReasonSchema,
  ConfirmDialog,
} from "../src/dialog/index.ts";

const Message = UiSchema.TaggedEnum({
  Closed: { reason: DialogCloseReasonSchema },
  Confirmed: {},
  Typed: { value: Schema.String },
});

const Probe = Html.component({
  message: Message,
  model: Schema.Struct({
    confirmed: Schema.Boolean,
    open: Schema.Boolean,
    reason: Schema.NullOr(DialogCloseReasonSchema),
    typed: Schema.String,
  }),
  name: "DialogProbe",
  props: Schema.Struct({
    destructive: Schema.optional(Schema.Boolean),
    kind: Schema.Literals(["dialog", "confirm"]),
    name: Schema.optional(Schema.String),
    open: Schema.optional(Schema.Boolean),
    typed: Schema.optional(Schema.String),
  }),
}).make({
  init: ($) => ({
    confirmed: false,
    open: $.props.open ?? true,
    reason: null,
    typed: $.props.typed ?? "",
  }),
  update: {
    Closed: ($, { reason }) => $.evolve({ open: false, reason }),
    Confirmed: ($) => $.evolve({ confirmed: true, open: false }),
    Typed: ($, { value }) => $.evolve({ typed: value }),
  },
  view: (h, model) => {
    const close = (reason: DialogCloseReason) => Message.Closed({ reason });
    const common = {
      description: "This cannot be undone.",
      onClose: close,
      open: model.open,
      title: "Delete namespace",
    };
    return h.props.kind === "confirm"
      ? ConfirmDialog(h, {
          ...common,
          destructive: h.props.destructive,
          fieldId: "confirm-name",
          confirmLabel: "Delete",
          name: h.props.name ?? "",
          onConfirm: Message.Confirmed(),
          onTyped: (value) => Message.Typed({ value }),
          typed: model.typed,
        })
      : Dialog(h, {
          ...common,
          children: h.p.children("The namespace has unsaved changes."),
        });
  },
});

const withHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(TestHost.layer()));

describe("the dialog", () => {
  it.effect("is a modal labelled by its title and described by its copy", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, { kind: "dialog" });
        const popup = root.get(Locator.attr("role", "dialog"));
        assert.equal(popup.attrs?.["aria-modal"], "true");
        const labelId = popup.attrs?.["aria-labelledby"];
        assert.isString(labelId);
        assert.equal(
          Locator.textOf(root.get(Locator.attr("id", labelId ?? ""))),
          "Delete namespace"
        );
        assert.equal(
          Locator.textOf(root.get(Locator.className("dialog-description"))),
          "This cannot be undone."
        );
      })
    )
  );

  it.effect("Escape asks the page to close with the typed reason", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, { kind: "dialog" });
        const { host } = yield* TestHost.TestHost;
        const tracked = host
          .mounts()
          .find((mount) => mount.mount.name === "TrackDialog");
        assert.isDefined(tracked);
        tracked?.answer({ _tag: "PressedEscape" });
        yield* TestHost.settle;
        assert.equal(root.model()?.open, false);
        assert.equal(root.model()?.reason, "escape-key");
      })
    )
  );

  it.effect(
    "Cancel asks the page to close and the primitive never closes itself",
    () =>
      withHost(
        Effect.gen(function* () {
          const root = yield* TestHost.mount(Probe, { kind: "dialog" });
          Locator.fire(
            root.get(Locator.text("Cancel", { exact: true })),
            "click"
          );
          yield* TestHost.settle;
          assert.equal(root.model()?.open, false);
          assert.equal(root.model()?.reason, "cancel-press");
        })
      )
  );
});

describe("the confirm dialog", () => {
  it.effect("names what it confirms and asks for the exact name", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {
          kind: "confirm",
          destructive: true,
          name: "prod-eu-west",
          typed: "prod-eu-we",
        });
        const confirm = () => root.get(Locator.text("Delete", { exact: true }));
        assert.equal(confirm().attrs?.disabled, "");
        assert.equal(
          Locator.textOf(root.get(Locator.tag("label"))),
          "Type prod-eu-west to confirm"
        );
        const input = root.get(Locator.tag("input"));
        assert.equal(input.attrs?.["aria-invalid"], "true");
        assert.equal(
          Locator.textOf(root.get(Locator.attr("role", "alert"))),
          'That does not match "prod-eu-west".'
        );
      })
    )
  );

  it.effect("opens the gate only on the exact name, then confirms", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {
          kind: "confirm",
          destructive: true,
          name: "prod-eu-west",
          typed: "prod-eu-we",
        });
        const confirm = () => root.get(Locator.text("Delete", { exact: true }));
        Locator.fire(root.get(Locator.tag("input")), "input", {
          checked: false,
          value: "prod-eu-west ",
        });
        yield* TestHost.settle;
        assert.equal(confirm().attrs?.disabled, "");
        Locator.fire(root.get(Locator.tag("input")), "input", {
          checked: false,
          value: "prod-eu-west",
        });
        yield* TestHost.settle;
        assert.isUndefined(confirm().attrs?.disabled);
        assert.isUndefined(root.query(Locator.attr("role", "alert")));
        Locator.fire(confirm(), "click");
        yield* TestHost.settle;
        assert.equal(root.model()?.confirmed, true);
      })
    )
  );

  it.effect("an ordinary confirmation needs no typed name", () =>
    withHost(
      Effect.gen(function* () {
        const root = yield* TestHost.mount(Probe, {
          kind: "confirm",
          name: "prod-eu-west",
        });
        const confirm = () => root.get(Locator.text("Delete", { exact: true }));
        assert.isUndefined(confirm().attrs?.disabled);
        assert.isUndefined(root.query(Locator.tag("input")));
      })
    )
  );
});
