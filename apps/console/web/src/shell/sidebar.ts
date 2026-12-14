// The shell's sidebar: the brand, then the registry's nav — grouped,
// each entry carrying its icon, current-page state from the entry's own
// predicate. A plain view function over the Html handle, like the
// design package's primitives; the app places it and passes the route.
import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

import type { NavEntry } from "../registry/page.ts";

export const focusMobileMenuToggle = () =>
  globalThis.requestAnimationFrame(() => {
    const toggle = globalThis.document.querySelector<HTMLButtonElement>(
      ".mobile-menu-toggle"
    );
    if (toggle?.getClientRects().length) {
      toggle.focus();
    }
  });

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
  readonly onNavigate: () => M;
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
      h.div
        .class("sidebar-brand")
        .children(
          h.span.class("sidebar-mark").children("homelab"),
          h.span.class("sidebar-sub").children("console")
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
                    .on("click", options.onNavigate)
                    .class("sidebar-link")
                    .children(
                      Icon(h, { name: entry.icon }),
                      h.span.children(entry.label)
                    )
                )
              )
            )
          )
      )
    );
