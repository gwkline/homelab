// The Select and Menu gallery entry: a closed and an open select over the
// same options, one of them disabled, and a closed and an open menu of
// actions. The open instances start open because a screenshot can't press
// them, and the shell's theme toggle repaints the whole page.
import type { MenuAction } from "@homelab/design/Menu";
import { Menu } from "@homelab/design/Menu";
import type { SelectOption } from "@homelab/design/Select";
import { Select } from "@homelab/design/Select";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const THEMES: readonly SelectOption[] = [
  { label: "System", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
  { disabled: true, label: "High contrast (unavailable)", value: "contrast" },
];

const ACTIONS: readonly MenuAction[] = [
  { label: "Restart", value: "restart" },
  { label: "Drain", value: "drain" },
  { disabled: true, label: "Delete (unavailable)", value: "delete" },
];

export const SelectGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Select and Menu" })
    .class("panel")
    .children(
      GalleryHeading(h, "Select and Menu"),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "The trigger is a combobox and the list a listbox of options; the menu carries actions with the same mechanics. One option and one action are disabled."
          ),
        Select(h, {
          key: "select",
          props: {
            defaultValue: "system",
            items: THEMES,
            label: "Theme",
            placeholder: "Select a theme",
          },
        }),
        Select(h, {
          key: "select-open",
          props: {
            defaultOpen: true,
            defaultValue: "dark",
            items: THEMES,
            label: "Theme (open)",
          },
        }),
        Menu(h, {
          key: "menu",
          props: { items: ACTIONS, label: "Actions" },
        }),
        Menu(h, {
          key: "menu-open",
          props: { defaultOpen: true, items: ACTIONS, label: "Actions (open)" },
        })
      )
    );
