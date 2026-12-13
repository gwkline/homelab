// The drawer specimen is wired by the Gallery's parent model so its real
// open and close requests can be exercised with the keyboard.
import { Drawer } from "@homelab/design/Drawer";
import type { Html } from "effect/ui/html";

const HINTS: readonly { readonly name: string; readonly meta: string }[] = [
  { meta: "8 vCPU", name: "web-01" },
  { meta: "4 vCPU", name: "db-01" },
  { meta: "2 vCPU", name: "edge-01" },
];

export interface DrawerGalleryOptions<M> {
  readonly onClose: () => M;
  readonly onOpen: () => M;
  readonly open: boolean;
}

export const DrawerGallery = <M>(
  h: Html.H<M>,
  options: DrawerGalleryOptions<M>
) => {
  const triggerId = h.id("drawer-gallery-trigger");
  return h.section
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
            "A non-modal preview stays alongside its list. Escape and the close control ask the caller to close it; focus can move behind the drawer."
          ),
        h.button
          .attrs({ id: triggerId, type: "button" })
          .class("button", "button-secondary", "button-sm")
          .on("click", options.onOpen())
          .children("Open drawer preview"),
        options.open
          ? h.div.class("drawer-gallery-stage").children(
              h.div
                .class("drawer-gallery-list")
                .children(
                  HINTS.map((row) =>
                    h.div
                      .key(row.name)
                      .class("drawer-gallery-row")
                      .children(
                        h.span
                          .class("drawer-gallery-row-name")
                          .children(row.name),
                        h.span
                          .class("drawer-gallery-row-meta")
                          .children(row.meta)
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
                onClose: () => {
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLElement>(`#${triggerId}`)
                      ?.focus()
                  );
                  return options.onClose();
                },
                open: true,
                title: "web-01",
              })
            )
          : null
      )
    );
};
