// The IconButton primitive: an icon-only control whose accessible name is
// its aria-label, with an optional tooltip that is only a visual affordance.
// The label always stays on the real <button>; the tooltip is hidden from
// assistive technology so it never becomes the only place the name exists.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Tooltip } from "effect/ui/kit";

import { Icon } from "../icon/icon.ts";

import "./iconbutton.css";

export const IconButtonProps = Schema.Struct({
  // An initial open state for the tooltip, so a gallery can show the open
  // face without a pointer or keyboard event. Interactions still own it.
  defaultOpen: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  icon: Schema.String,
  // The control's accessible name. It is required: an icon-only control
  // must never ship without one.
  label: Schema.String,
  // The tooltip's text. Absent means no tooltip at all; the label is the
  // button's name either way.
  tooltip: Schema.optional(Schema.String),
});

export const IconButtonMessage = UiSchema.TaggedEnum({
  Pressed: {},
  RequestedClose: {},
  RequestedOpen: {},
});

// A press leaves the primitive so the page can act on it; the tooltip's
// open state never leaves.
export const IconButtonEvents = UiSchema.TaggedEnum({
  Pressed: {},
});

export const IconButton = Html.component({
  events: IconButtonEvents,
  message: IconButtonMessage,
  model: Schema.Struct({ open: Schema.Boolean }),
  name: "IconButton",
  props: IconButtonProps,
}).make({
  init: ($) => ({ open: $.props.defaultOpen === true }),
  update: {
    Pressed: ($) => $.emit(IconButtonEvents.Pressed()),
    RequestedClose: ($) => $.evolve({ open: false }),
    RequestedOpen: ($) => $.evolve({ open: true }),
  },
  view: (h, model) => {
    const button = h.button
      .attrs({
        "aria-label": h.props.label,
        type: "button",
      })
      .class("icon-button")
      .disabled(h.props.disabled === true)
      .children(Icon(h, { name: h.props.icon }))
      .on("click", IconButtonMessage.Pressed());

    if (h.props.tooltip === undefined) {
      return button;
    }

    return h.span.class("icon-button-wrap").children(
      Tooltip(h, {
        onEmit: {
          RequestedClose: () => IconButtonMessage.RequestedClose(),
          RequestedOpen: () => IconButtonMessage.RequestedOpen(),
        },
        props: {
          open: model.open,
          sideOffset: 4,
        },
        view: (tooltip) =>
          h.span.children(
            // Escape reaches the button whenever it is focused, which is the
            // case a keyboard user opens the tooltip in. The kit's own
            // document listener covers the hover-only case.
            tooltip
              .trigger(button)
              .on("keydown", (event: Html.KeyPayload) =>
                event.key === "Escape"
                  ? IconButtonMessage.RequestedClose()
                  : undefined
              ),
            tooltip
              .positioner(h.div)
              .class("icon-button-positioner")
              .children(
                tooltip
                  .popup(h.div)
                  .class("icon-button-tip")
                  .attrs({ "aria-hidden": "true" })
                  .children(h.props.tooltip ?? "")
              )
          ),
      })
    );
  },
});
