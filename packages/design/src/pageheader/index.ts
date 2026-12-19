import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import "./pageheader.css";

// One stop in the trail. Ancestors are links; the last crumb is the
// current page, so it may omit href and is never a link to itself.
export interface PageCrumb {
  readonly href?: string | undefined;
  readonly label: string;
}

export interface PageHeaderOptions<M> {
  readonly actions?: Input<M> | undefined;
  readonly breadcrumbs?: readonly PageCrumb[] | undefined;
  readonly headingLevel?: 1 | 2 | 3;
  readonly status?: Input<M> | undefined;
  readonly title: string;
}

const Crumb = <M>(h: Html.H<M>, item: PageCrumb, current: boolean) =>
  h.li
    .key(item.label)
    .attrs(current ? { "aria-current": "page" } : {})
    .class("pageheader-crumb")
    .children(
      current || item.href === undefined
        ? h.span.class("pageheader-crumb-label").children(item.label)
        : h.a
            .attr("href", item.href)
            .class("pageheader-crumb-link")
            .children(item.label)
    );

// The trail is structure only: the primitive renders the nav, the list
// and the current-page marking; the caller supplies where each link
// points.
const Breadcrumbs = <M>(h: Html.H<M>, crumbs: readonly PageCrumb[]) =>
  h.nav
    .attrs({ "aria-label": "Breadcrumb" })
    .class("pageheader-breadcrumb")
    .children(
      h.ol
        .class("pageheader-breadcrumb-list")
        .children(
          crumbs.map((item, index) =>
            Crumb(h, item, index === crumbs.length - 1)
          )
        )
    );

// The page's one title row: an optional trail above it, and optional
// status and action fragments beside it. An absent slot is absent, not
// an empty box, so a bare header stays a bare header.
export const PageHeader = <M>(h: Html.H<M>, options: PageHeaderOptions<M>) => {
  const heading = { 1: h.h1, 2: h.h2, 3: h.h3 }[options.headingLevel ?? 1];
  const crumbs = options.breadcrumbs ?? [];
  const hasTrailing =
    options.status !== undefined || options.actions !== undefined;
  return h.header
    .class("pageheader")
    .children(
      crumbs.length === 0 ? null : Breadcrumbs(h, crumbs),
      h.div
        .class("pageheader-main")
        .children(
          heading.class("page-title").children(options.title),
          hasTrailing
            ? h.div
                .class("pageheader-slots")
                .children(
                  options.status === undefined
                    ? null
                    : h.div.class("pageheader-status").children(options.status),
                  options.actions === undefined
                    ? null
                    : h.div
                        .class("pageheader-actions")
                        .children(options.actions)
                )
            : null
        )
    );
};
