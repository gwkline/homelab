// The drawer gallery entry: an open, non-modal preview over a hinted
// list. The stage contains the fixed drawer so the specimen dims the
// rows it belongs to instead of covering the whole gallery page. The
// shell's theme switch flips the tokens underneath the same markup, so
// the dim, panel and fields read in both themes. The close affordance is
// a specimen: a gallery shows a state, it does not run a page.
import { Drawer } from "@homelab/design/Drawer";
import type { Html } from "effect/ui/html";

const HINTS: readonly {
  readonly name: string;
  readonly meta: string;
}[] = [
  { meta: "8 vCPU", name: "web-01" },
  { meta: "4 vCPU", name: "db-01" },
  { meta: "2 vCPU", name: "edge-01" },
];

export const DrawerGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Drawer" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Drawer")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "A non-modal preview slides over the list and leaves it alive: Escape and the close control ask the page to close, while the body stays exactly the fragment the caller hands over."
          ),
        h.div.class("drawer-gallery-stage").children(
          h.div
            .class("drawer-gallery-list")
            .children(
              HINTS.map((row) =>
                h.div
                  .key(row.name)
                  .class("drawer-gallery-row")
                  .children(
                    h.span.class("drawer-gallery-row-name").children(row.name),
                    h.span.class("drawer-gallery-row-meta").children(row.meta)
                  )
              )
            ),
          Drawer(h, {
            body: h.dl
              .class("facts")
              .children(
                h.dt.children("Name"),
                h.dd.children("web-01"),
                h.dt.children("CPU"),
                h.dd.children("8 vCPU")
              ),
            open: true,
            title: "web-01",
          })
        )
      )
    );
