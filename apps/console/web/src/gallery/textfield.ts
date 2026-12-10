// The TextField and SearchField gallery entry: every state the pair can be
// in, once. The theme switch above the gallery flips both themes over these
// specimens; the handlers are left out because a specimen shows a state, it
// does not run a page.
import type { Html } from "effect/ui/html";

import {
  SearchField,
  TextField,
} from "../../../../../packages/design/src/textfield/index.ts";

export const TextFieldGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "TextField" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("TextField")),
      h.div.class("panel-body").children(
        TextField(h, {
          id: "gallery-text-empty",
          label: "Name",
          placeholder: "e.g. web-01",
          value: "",
        }),
        TextField(h, {
          id: "gallery-text-filled",
          label: "Name",
          value: "web-01",
        }),
        TextField(h, {
          error: "Enter a name",
          id: "gallery-text-error",
          label: "Name",
          value: "",
        }),
        TextField(h, {
          disabled: true,
          id: "gallery-text-disabled",
          label: "Name",
          value: "web-01",
        }),
        SearchField(h, {
          id: "gallery-search-empty",
          label: "Search",
          placeholder: "Search machines",
          value: "",
        }),
        SearchField(h, {
          id: "gallery-search-clearable",
          label: "Search",
          value: "web-01",
        }),
        SearchField(h, {
          id: "gallery-search-hint",
          label: "Search",
          shortcut: "/",
          value: "",
        }),
        SearchField(h, {
          disabled: true,
          id: "gallery-search-disabled",
          label: "Search",
          value: "web-01",
        })
      )
    );
