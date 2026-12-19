import { Button } from "@homelab/design/Button";
import { PageHeader } from "@homelab/design/PageHeader";
import { Status } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

// The PageHeader gallery: the full shape (two-crumb trail, status and
// two actions) beside the bare title-only header, so the reviewer sees
// the header with and without every optional slot.
export const PageHeaderGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "PageHeader" })
    .class("panel")
    .children(
      GalleryHeading(h, "PageHeader"),
      h.div.class("panel-body").children(
        PageHeader(h, {
          actions: [
            Button(h, { label: "Refresh", size: "sm" }),
            Button(h, { label: "Open", size: "sm", variant: "primary" }),
          ],
          breadcrumbs: [
            { href: "#/machines", label: "Machines" },
            { label: "node-a" },
          ],
          headingLevel: 3,
          status: Status(h, "ok", "live"),
          title: "node-a",
        }),
        PageHeader(h, { headingLevel: 3, title: "Bare page" })
      )
    );
