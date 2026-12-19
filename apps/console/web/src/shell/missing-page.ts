import { PageLayout } from "@homelab/design/PageLayout";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";

export const MissingPage = <M>(h: Html.H<M>, onSearch: () => M) =>
  PageLayout(h, {
    body: [
      h.div
        .class("muted")
        .children("This address doesn’t match a page in the Console."),
      h.div
        .class("recovery-actions")
        .children(
          h.a.attr("href", AppRoute.Overview.href()).children("Go to Overview"),
          h.button
            .attrs({ id: "recovery-search", type: "button" })
            .class("button", "button-secondary", "button-sm")
            .on("click", onSearch)
            .children("Search the Console")
        ),
    ],
    layout: "detail",
    title: "Page not found",
  });
