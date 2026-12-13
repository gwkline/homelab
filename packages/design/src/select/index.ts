// Select delegates combobox interaction and placement to the kit. The
// design component owns the chosen value and renders the styled parts.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Select as KitSelect } from "effect/ui/kit";

import { Icon } from "../icon/icon.ts";

import "./select.css";

export {
  Menu,
  MenuAction,
  MenuEvents,
  MenuMessage,
  MenuProps,
} from "./menu.ts";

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
