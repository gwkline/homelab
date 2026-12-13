import { Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListNavigation, Positioning, Typeahead } from "effect/ui/kit";

import { TrackMenuFocus, menuOverlayMessages } from "./menu-overlay.ts";

export const MenuAction = Schema.Struct({
  disabled: Schema.optional(Schema.Boolean),
  label: Schema.String,
  value: Schema.String,
});

export type MenuAction = typeof MenuAction.Type;

export const MenuProps = Schema.Struct({
  defaultOpen: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  items: Schema.Array(MenuAction),
  label: Schema.String,
});

export const MenuMessage = UiSchema.TaggedEnum({
  Highlighted: {},
  Hovered: { value: Schema.NullOr(Schema.String) },
  Picked: { value: Schema.String },
  PressedKey: { key: Schema.String },
  ReleasedSpace: {},
  RequestedOpen: {},
  RequestedQuery: {},
  Settled: {},
  Toggled: { held: Schema.Boolean, key: Schema.NullOr(Schema.String) },
  TypingExpired: {},
  ...menuOverlayMessages,
});

type Message = typeof MenuMessage.Type;

export const MenuEvents = UiSchema.TaggedEnum({
  Picked: { action: Schema.String },
});

const flag = (show: boolean) => (show ? "" : undefined);

const plain = (event: Html.KeyPayload) =>
  !event.alt && !event.composing && !event.ctrl && !event.meta;

const triggerMouseDown = ({ button, pointerType }: Html.PointerPayload) =>
  button === 0 && pointerType !== "touch"
    ? MenuMessage.Toggled({ held: true, key: null })
    : undefined;

const triggerClick = ({ pointerType }: Html.PointerPayload) =>
  pointerType === "touch" || pointerType === ""
    ? MenuMessage.Toggled({
        held: false,
        key: pointerType === "" ? "Enter" : null,
      })
    : undefined;

const triggerKey = (event: Html.KeyPayload) =>
  plain(event) && (event.key === "ArrowDown" || event.key === "ArrowUp")
    ? MenuMessage.Toggled({ held: false, key: event.key })
    : undefined;

const menuKeys = new Set([
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
  "Escape",
  "Enter",
]);
const popupKey = (event: Html.KeyPayload) =>
  plain(event) && (menuKeys.has(event.key) || Typeahead.isPrintable(event))
    ? MenuMessage.PressedKey({ key: event.key })
    : undefined;

const closed = {
  active: null,
  held: false,
  keyboard: false,
  open: false,
  spaceDown: false,
  typeahead: Typeahead.initial,
};

const Model = Schema.Struct({
  active: Schema.NullOr(Schema.String),
  held: Schema.Boolean,
  keyboard: Schema.Boolean,
  open: Schema.Boolean,
  spaceDown: Schema.Boolean,
  typeahead: Typeahead.State,
});

type Update = Component.Update<
  typeof Model.Type,
  Message,
  typeof MenuEvents.Type,
  typeof MenuProps.Type
>;

const pick = ($: Update, value: string | null) => {
  const item = $.props.items.find((action) => action.value === value);
  if (
    !$.model.open ||
    $.props.disabled === true ||
    !ListNavigation.available(item)
  ) {
    return $.evolve({ held: false, spaceDown: false });
  }
  return $.set(closed).emit(MenuEvents.Picked({ action: item.value }));
};

// The design exposes a single trigger and a flat list of actions. Keep its
// action state here and share the kit's smaller overlay and navigation pieces.
export const Menu = Html.component({
  events: MenuEvents,
  message: MenuMessage,
  model: Model,
  name: "Menu",
  props: MenuProps,
  restore: ({ open }) => ({ ...closed, open }),
}).make({
  init: ($) => ({ ...closed, open: $.props.defaultOpen === true }),
  update: {
    Highlighted: ($) => $.model,
    Hovered: ($, { value }) => $.evolve({ active: value, keyboard: false }),
    Picked: ($, { value }) => pick($, value),
    PressedKey: ($, { key }) => {
      const { items } = $.props;
      const { active, open, typeahead } = $.model;
      if (!open) {
        return $.model;
      }
      const at = items.findIndex((item) => item.value === active);
      const index = ListNavigation.target(key, { at, last: items.length - 1 });
      if (index !== undefined) {
        return $.evolve({
          active: items[index]?.value ?? null,
          keyboard: true,
        });
      }
      if (key === "Escape") {
        return closed;
      }
      if (key === "Enter") {
        return pick($, active);
      }
      if (key === " " && !Typeahead.isTyping(typeahead)) {
        return $.evolve({ spaceDown: true });
      }
      const typed = Typeahead.step(
        typeahead,
        key,
        items.map(({ label }) => ({ label })),
        at
      );
      return $.evolve({
        active: items[typed.index]?.value ?? active,
        keyboard: true,
        typeahead: typed.state,
      }).run(Typeahead.waitReset(MenuMessage.TypingExpired, 500));
    },
    ReleasedPointer: ($, { outside, value }) => {
      if (!$.model.held) {
        return $.model;
      }
      return outside ? closed : pick($, value);
    },
    ReleasedSpace: ($) =>
      $.model.spaceDown ? pick($, $.model.active) : $.model,
    RequestedClose: () => closed,
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedQuery: ($) => $.model,
    Settled: ($) => $.model,
    Toggled: ($, { held, key }) => {
      if ($.props.disabled === true) {
        return $.model;
      }
      if ($.model.open) {
        return key === "ArrowUp" || key === "ArrowDown" ? $.model : closed;
      }
      const enabled = $.props.items.filter(ListNavigation.available);
      const active = key === "ArrowUp" ? enabled.at(-1) : enabled[0];
      return $.set({
        ...closed,
        active: key === null ? null : (active?.value ?? null),
        held,
        keyboard: key !== null,
        open: true,
      });
    },
    TypingExpired: ($) => $.evolve({ typeahead: Typeahead.reset }),
  },
  view: (h, model) => {
    const anchorId = h.id("trigger");
    const anchorSelector = `[id="${anchorId}"]`;
    const popupId = h.id("popup");
    const itemId = (value: string) => h.id("item", value);
    const position = Positioning.trackArgs(
      {},
      {
        anchorSelector,
        collisionAvoidance: Positioning.dropdownCollisionAvoidance,
        side: "bottom",
      }
    );
    const active = h.props.items.find((item) => item.value === model.active);
    const popup = h.div
      .class("menu-popup")
      .attrs({
        "aria-labelledby": anchorId,
        "data-open": flag(model.open),
        id: popupId,
        role: "menu",
        tabindex: "-1",
      })
      .on("keydown", popupKey, { preventDefault: true })
      .on("keyup", ({ key }) =>
        key === " " ? MenuMessage.ReleasedSpace() : undefined
      );
    const positioner = h.div
      .class("menu-positioner")
      .attr("style", Positioning.positionerStyle(position.positionMethod))
      .popover("manual", model.open);
    return h.div.class("menu").children(
      h.button
        .class("menu-trigger")
        .attrs({
          "aria-controls": model.open ? popupId : undefined,
          "aria-expanded": model.open ? "true" : "false",
          "aria-haspopup": "menu",
          "data-popup-open": flag(model.open),
          id: anchorId,
          type: "button",
        })
        .disabled(h.props.disabled === true)
        .on("mousedown", triggerMouseDown, { preventDefault: true })
        .on("click", triggerClick)
        .on("keydown", triggerKey, { preventDefault: true })
        .children(
          h.span.class("menu-trigger-label").children(h.props.label),
          h.span.attr("aria-hidden", "true").class("select-caret").children("▾")
        ),
      (model.open
        ? positioner.onMount(
            Positioning.TrackPosition(position).pipe(
              Mount.map(() => Component.noop)
            )
          )
        : positioner
      ).children(
        (model.open
          ? popup.onMount(
              TrackMenuFocus({
                activeId: active === undefined ? null : itemId(active.value),
                anchorId,
                held: model.held,
                keyboard: model.keyboard,
              })
            )
          : popup
        ).children(
          h.props.items.map((item) => {
            const off = item.disabled === true || h.props.disabled === true;
            const highlighted = model.open && model.active === item.value;
            return h.div
              .key(item.value)
              .class("menu-item")
              .attrs({
                "aria-disabled": off ? "true" : undefined,
                "data-disabled": flag(off),
                "data-highlighted": flag(highlighted),
                "data-value": item.value,
                id: itemId(item.value),
                role: "menuitem",
                tabindex: highlighted ? "0" : "-1",
              })
              .on("pointermove", ({ pointerType }) =>
                pointerType !== "touch" && !highlighted
                  ? MenuMessage.Hovered({ value: item.value })
                  : undefined
              )
              .on("pointerleave", ({ pointerType }) =>
                pointerType !== "touch" && highlighted && !model.keyboard
                  ? MenuMessage.Hovered({ value: null })
                  : undefined
              )
              .on("click", MenuMessage.Picked({ value: item.value }))
              .children(h.span.class("menu-item-text").children(item.label));
          })
        )
      )
    );
  },
});
