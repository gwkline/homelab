import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { PageHeader } from "../pageheader/index.ts";
import type { PageHeaderOptions } from "../pageheader/index.ts";

import "./pagelayout.css";

export interface PageLayoutOptions<M, R = never> extends PageHeaderOptions<M> {
  readonly body: Input<M, R>;
  readonly layout:
    | "dashboard"
    | "collection"
    | "inspector"
    | "explorer"
    | "detail";
  readonly notice?: Input<M>;
  readonly supporting?: Input<M>;
  readonly toolbar?: Input<M, R>;
}

// The caller owns selection and routing. Keeping the primary content
// mounted preserves the list position while a narrow inspector is open.
export const PageLayout = <M, R = never>(
  h: Html.H<M>,
  options: PageLayoutOptions<M, R>
) =>
  h.section
    .class("page-layout")
    .attrs({ "data-layout": options.layout })
    .children(
      PageHeader(h, options),
      options.notice,
      options.toolbar,
      h.div
        .class("page-layout-content")
        .children(
          h.div.class("page-layout-body").children(options.body),
          options.supporting === undefined || options.supporting === null
            ? null
            : h.div.class("page-layout-support").children(options.supporting)
        )
    );

const focusInspector = Mount.make("FocusInspector", {}, (node: HTMLElement) =>
  Effect.sync(() => node.focus()).pipe(Effect.as(Component.noop))
);

export interface InspectorOptions<M> {
  readonly body: Input<M>;
  readonly onClose: () => M;
  readonly returnTo: string;
  readonly title: string;
}

// The trigger becomes visible again only after the selection is cleared.
export const Inspector = <M>(h: Html.H<M>, options: InspectorOptions<M>) => {
  const close = () => {
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`#${CSS.escape(options.returnTo)}`)
        ?.focus()
    );
    return options.onClose();
  };
  return h.section
    .attrs({ "aria-label": options.title, tabindex: "-1" })
    .class("page-inspector")
    .onMount(focusInspector({}))
    .on("keydown", (event) => (event.key === "Escape" ? close() : undefined))
    .children(
      h.button
        .class("button", "button-secondary", "button-sm")
        .attrs({ type: "button" })
        .on("click", close)
        .children("Back to list"),
      h.strong.children(options.title),
      options.body
    );
};
