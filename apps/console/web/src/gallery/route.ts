// The gallery's own frame (DS-00): a dev-only route that renders
// every primitive in every state, in both themes — it is what the
// vision reviewer screenshots before any page task starts. The
// theme rides the shell's own toggle, so both themes are one click
// apart on the same page. Each primitive task adds one file beside
// this one; the registry composes them here and nowhere else.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

<<<<<<< HEAD
import { IconButtonGallery } from "./iconbutton.ts";
=======
import { PanelGallery } from "./panel.ts";
>>>>>>> fe7bac9 (feat(design): DS-09 Panel, Card and SectionHeader)
import { StatusGallery } from "./status.ts";
import { StatusBadgeGallery } from "./statusbadge.ts";
import { TextGallery } from "./text.ts";

export const GalleryMessage = UiSchema.TaggedEnum({});

// One gallery section: a title and what the primitive renders. Every
// entry is a plain view fragment over the caller's h, so the gallery
// is pure rendering — no queries, no scenario wiring of its own.
export const GalleryDef = Html.component({
  message: GalleryMessage,
  model: Schema.Null,
  name: "Gallery",
});

export const GalleryLive = GalleryDef.make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.section
      .attrs({ "aria-label": "Design gallery" })
      .class("page")
      .children(
        h.h1.class("page-title").children("Design gallery"),
        h.p
          .class("muted")
          .children(
            "Every primitive in every state; the theme switch above flips the whole page."
          ),
        TextGallery(h),
        StatusGallery(h),
<<<<<<< HEAD
        IconButtonGallery(h),
        StatusBadgeGallery(h)
=======
        PanelGallery(h)
>>>>>>> fe7bac9 (feat(design): DS-09 Panel, Card and SectionHeader)
      ),
});
