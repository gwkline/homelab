// The toggle gallery: a checkbox and a switch, each off, on, with a
// hint, and disabled on and off. The shell's theme switch flips the whole
// page, so these read in both themes without duplicating the markup.
import { Checkbox, Switch } from "@homelab/design/Checkbox";
import type { Html } from "effect/ui/html";

export const CheckboxGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Checkbox and Switch" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Checkbox and Switch")),
      h.div.class("panel-body").children(
        Checkbox(h, { props: { checked: false, label: "Unchecked" } }),
        Checkbox(h, { props: { checked: true, label: "Checked" } }),
        Checkbox(h, {
          props: {
            checked: false,
            hint: "A short hint explains the consequence",
            label: "Unchecked with a hint",
          },
        }),
        Checkbox(h, {
          props: {
            checked: true,
            hint: "A short hint explains the consequence",
            label: "Checked with a hint",
          },
        }),
        Checkbox(h, {
          props: {
            checked: false,
            disabled: true,
            label: "Disabled unchecked",
          },
        }),
        Checkbox(h, {
          props: { checked: true, disabled: true, label: "Disabled checked" },
        }),
        Switch(h, { props: { checked: false, label: "Off" } }),
        Switch(h, { props: { checked: true, label: "On" } }),
        Switch(h, {
          props: {
            checked: false,
            hint: "A short hint explains the consequence",
            label: "Off with a hint",
          },
        }),
        Switch(h, {
          props: {
            checked: true,
            hint: "A short hint explains the consequence",
            label: "On with a hint",
          },
        }),
        Switch(h, {
          props: { checked: false, disabled: true, label: "Disabled off" },
        }),
        Switch(h, {
          props: { checked: true, disabled: true, label: "Disabled on" },
        })
      )
    );
