// A Select is the kit's headless combobox with this design's skin: the
// kit owns the keyboard, pointer, placement and focus contract, and this
// component owns only the open state and the chosen value. Every change
// arrives as a message, so the view renders the model and never writes the
// DOM. A Menu is the same mechanics carrying actions instead of values,
// which is why it shares the trigger and popup vocabulary.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Menu as KitMenu, Select as KitSelect } from "effect/ui/kit";

import { Icon } from "../icon/icon.ts";

import "./select.css";

export const SelectOption = Schema.Struct({
  disabled: Schema.optional(Schema.Boolean),
  label: Schema.String,
  value: Schema.String,
});

export type SelectOption = typeof SelectOption.Type;

export const SelectProps = Schema.Struct({
  // The initial state lets a gallery show a selection and an open list
  // without a pointer; interactions own both afterwards.
  defaultOpen: Schema.optional(Schema.Boolean),
  defaultValue: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  items: Schema.Array(SelectOption),
  label: Schema.String,
  placeholder: Schema.optional(Schema.String),
});

export const SelectMessage = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
  RequestedClose: {},
  RequestedOpen: {},
  Settled: {},
});

export const SelectEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
});

export const Select = Html.component({
  events: SelectEvents,
  message: SelectMessage,
  model: Schema.Struct({
    open: Schema.Boolean,
    value: Schema.NullOr(Schema.String),
  }),
  name: "Select",
  props: SelectProps,
}).make({
  init: ($) => ({
    open: $.props.defaultOpen === true,
    value: $.props.defaultValue ?? null,
  }),
  update: {
    Picked: ($, { value }) =>
      $.evolve({ value }).emit(SelectEvents.Picked({ value })),
    RequestedClose: ($) => $.evolve({ open: false }),
    RequestedOpen: ($) => $.evolve({ open: true }),
    Settled: ($) => $.set($.model),
  },
  view: (h, model) =>
    KitSelect(h, {
      onEmit: {
        Picked: ({ value }) =>
          typeof value === "string"
            ? SelectMessage.Picked({ value })
            : undefined,
        RequestedClose: () => SelectMessage.RequestedClose(),
        RequestedOpen: () => SelectMessage.RequestedOpen(),
        Settled: () => SelectMessage.Settled(),
      },
      props: {
        disabled: h.props.disabled,
        items: h.props.items,
        open: model.open,
        placeholder: h.props.placeholder,
        value: model.value ?? "",
      },
      view: (select) =>
        h.div.class("select").children(
          select.label(h.div).class("select-label").children(h.props.label),
          select
            .trigger(h.button)
            .class("select-trigger")
            .children(
              select.value(h.span).class("select-value"),
              h.span
                .attr("aria-hidden", "true")
                .class("select-caret")
                .children("▾")
            ),
          select
            .positioner(h.div)
            .class("select-positioner")
            .children(
              select
                .popup(h.div)
                .class("select-popup")
                .children(
                  h.props.items.map((item) =>
                    select
                      .item({
                        element: h.div
                          .attrs({ "data-value": item.value })
                          .class("select-item"),
                        value: item.value,
                      })
                      .children(
                        select
                          .itemText(h.div)
                          .class("select-item-text")
                          .children(item.label),
                        select
                          .itemIndicator({
                            element: h.span.class("select-check"),
                            value: item.value,
                          })
                          ?.children(Icon(h, { name: "check" }))
                      )
                  )
                )
            )
        ),
    }),
});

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
  Picked: { value: Schema.String },
  RequestedClose: {},
  RequestedOpen: {},
  RequestedQuery: {},
  Settled: {},
});

export const MenuEvents = UiSchema.TaggedEnum({
  Picked: { action: Schema.String },
});

export const Menu = Html.component({
  events: MenuEvents,
  message: MenuMessage,
  model: Schema.Struct({ open: Schema.Boolean }),
  name: "Menu",
  props: MenuProps,
}).make({
  init: ($) => ({ open: $.props.defaultOpen === true }),
  update: {
    Highlighted: ($) => $.set($.model),
    Picked: ($, { value }) => $.emit(MenuEvents.Picked({ action: value })),
    RequestedClose: ($) => $.evolve({ open: false }),
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedQuery: ($) => $.set($.model),
    Settled: ($) => $.set($.model),
  },
  view: (h, model) =>
    KitMenu(h, {
      onEmit: {
        Highlighted: () => MenuMessage.Highlighted(),
        Picked: ({ value }) => MenuMessage.Picked({ value }),
        RequestedClose: () => MenuMessage.RequestedClose(),
        RequestedOpen: () => MenuMessage.RequestedOpen(),
        RequestedQuery: () => MenuMessage.RequestedQuery(),
        Settled: () => MenuMessage.Settled(),
      },
      props: {
        disabled: h.props.disabled,
        items: h.props.items,
        open: model.open,
      },
      view: (menu) =>
        h.div.class("menu").children(
          menu
            .trigger({ element: h.button.class("menu-trigger") })
            .children(
              h.span.class("menu-trigger-label").children(h.props.label),
              h.span
                .attr("aria-hidden", "true")
                .class("select-caret")
                .children("▾")
            ),
          menu
            .positioner(h.div)
            .class("menu-positioner")
            .children(
              menu
                .popup(h.div)
                .class("menu-popup")
                .children(
                  h.props.items.map((item) =>
                    menu
                      .item({
                        element: h.div
                          .attrs({ "data-value": item.value })
                          .class("menu-item"),
                        value: item.value,
                      })
                      .children(
                        h.span.class("menu-item-text").children(item.label)
                      )
                  )
                )
            )
        ),
    }),
});
