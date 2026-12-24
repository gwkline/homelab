import type { Html } from "effect/ui/html";

interface PanelLink {
  readonly href: string;
  readonly label: string;
  readonly selected: boolean;
}

export const PanelLinks = <M>(
  h: Html.H<M>,
  label: string,
  links: readonly PanelLink[]
) =>
  h.nav
    .attrs({ "aria-label": label })
    .class("workspace-links")
    .children(
      links.map((link) =>
        h.a
          .key(link.href)
          .attrs({
            "aria-current": link.selected ? "page" : undefined,
            href: link.href,
          })
          .children(link.label)
      )
    );
