// The shell's sidebar: the brand, then the registry's nav — grouped,
// each entry carrying its icon, current-page state from the entry's own
// predicate. A plain view function over the Html handle, like the
// design package's primitives; the app places it and passes the route.
import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

import type { NavEntry } from "../registry/page.ts";

export const focusMobileMenuToggle = () =>
  globalThis.requestAnimationFrame(() => {
    globalThis.document
      .querySelector<HTMLElement>("#console-navigation")
      ?.removeEventListener("keydown", trapMobileMenuFocus);
    const toggle = globalThis.document.querySelector<HTMLButtonElement>(
      ".mobile-menu-toggle"
    );
    if (toggle?.getClientRects().length) {
      toggle.focus();
    }
  });

export const focusMobileMenuClose = () =>
  globalThis.requestAnimationFrame(() => {
    const close =
      globalThis.document.querySelector<HTMLButtonElement>(
        ".mobile-menu-close"
      );
    if (close?.getClientRects().length) {
      globalThis.document
        .querySelector<HTMLElement>("#console-navigation")
        ?.addEventListener("keydown", trapMobileMenuFocus);
      close.focus();
    }
  });

// Keep keyboard focus inside the mobile drawer while it covers the page.
const trapMobileMenuFocus = (event: KeyboardEvent) => {
  if (
    event.key !== "Tab" ||
    !globalThis.matchMedia("(max-width: 45rem)").matches
  ) {
    return;
  }
  const navigation = globalThis.document.querySelector("#console-navigation");
  const focusable = [
    ...(navigation?.querySelectorAll<HTMLElement>(
      "button:not([disabled]), a[href]"
    ) ?? []),
  ].filter((element) => element.getClientRects().length > 0);
  const first = focusable.at(0);
  const last = focusable.at(-1);
  if (event.shiftKey && globalThis.document.activeElement === first && last) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    globalThis.document.activeElement === last &&
    first
  ) {
    event.preventDefault();
    first.focus();
  }
};

export const MobileMenuBackdrop = <M>(h: Html.H<M>, onClose: () => M) =>
  // ui-button: The menu backdrop is a full-screen pointer target beside the keyboard close button.
  h.button
    .class("mobile-menu-backdrop")
    .attrs({ "aria-hidden": "true", tabindex: "-1", type: "button" })
    .on("click", onClose);

export const MobileMenuToggle = <M>(
  h: Html.H<M>,
  options: {
    readonly expanded: boolean;
    readonly onOpen: () => M;
    readonly onClose: () => M;
  }
) =>
  h.button
    .class("mobile-menu-toggle")
    .attrs({
      "aria-controls": "console-navigation",
      "aria-expanded": `${options.expanded}`,
      "aria-label": options.expanded ? "Close menu" : "Open menu",
      type: "button",
    })
    .on("click", options.expanded ? options.onClose : options.onOpen)
    .children(Icon(h, { name: "menu", size: "1.25rem" }));

// One display group: consecutive entries sharing a group name.
interface NavGroup {
  readonly entries: readonly NavEntry[];
  readonly group: string;
}

// Nav entries grouped for display, preserving the index's order.
const groupsOf = (entries: readonly NavEntry[]): readonly NavGroup[] => {
  const groups: { entries: NavEntry[]; group: string }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last !== undefined && last.group === entry.group) {
      last.entries.push(entry);
    } else {
      groups.push({ entries: [entry], group: entry.group });
    }
  }
  return groups;
};

export interface ShellSidebarOptions<M> {
  readonly entries: readonly NavEntry[];
  readonly expanded: boolean;
  readonly onClose: () => M;
  readonly onNavigate: (href: string) => M;
  readonly route: { readonly _tag: string };
}

export const ShellSidebar = <M>(
  h: Html.H<M>,
  options: ShellSidebarOptions<M>
) =>
  h.nav
    .attrs({ "aria-label": "Console", id: "console-navigation" })
    .class("sidebar", options.expanded ? "sidebar-open" : "")
    .children(
      h.div.class("sidebar-brand").children(
        h.span.class("sidebar-mark").children("homelab"),
        h.span.class("sidebar-sub").children("console"),
        h.button
          .class("button", "button-ghost", "button-sm", "mobile-menu-close")
          .attrs({ "aria-label": "Close menu", type: "button" })
          .on("click", options.onClose)
          .children(Icon(h, { name: "x", size: "1.25rem" }))
      ),
      groupsOf(options.entries).map((group) =>
        h.div
          .attrs({ "aria-label": group.group })
          .class("sidebar-group")
          .children(
            h.span.class("sidebar-group-label").children(group.group),
            h.ul.class("sidebar-nav").children(
              group.entries.map((entry) =>
                h.li.key(entry.label).children(
                  h.a
                    .attr("href", entry.href())
                    .attrs({
                      "aria-current": entry.active(options.route)
                        ? "page"
                        : undefined,
                    })
                    .on("click", () => options.onNavigate(entry.href()))
                    .class("sidebar-link")
                    .children(
                      Icon(h, { name: entry.icon, size: "1rem" }),
                      h.span.children(entry.label)
                    )
                )
              )
            )
          )
      ),
      h.span.class("status-readonly").children("Read-only console")
    );
