import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

// The header strip shared by Panel and Card. Status and actions are the
// caller's fragments: the primitive decides where they sit, never what
// they say.
export interface SectionHeaderOptions<M> {
  readonly actions?: Input<M> | undefined;
  readonly status?: Input<M> | undefined;
  readonly title: string;
}

export const PanelHeader = <M>(h: Html.H<M>) => h.div.class("panel-header");

export const PanelTitle = <M>(h: Html.H<M>) => h.h2.class("panel-title");

export const PanelBody = <M>(h: Html.H<M>) => h.div.class("panel-body");

export const SectionHeader = <M>(
  h: Html.H<M>,
  options: SectionHeaderOptions<M>
) => {
  const hasSlots =
    options.status !== undefined || options.actions !== undefined;
  return PanelHeader(h).children(
    PanelTitle(h).children(options.title),
    hasSlots ? h.div.children(options.status, options.actions) : null
  );
};

export interface PanelOptions<M> {
  readonly actions?: Input<M> | undefined;
  readonly children: Input<M>;
  readonly status?: Input<M> | undefined;
  readonly title: string;
}

// A titled container. The title is both the visible heading and the
// section's accessible name, so assistive tech hears the same identity
// the page shows.
export const Panel = <M>(h: Html.H<M>, options: PanelOptions<M>) =>
  h.section
    .class("panel")
    .attrs({ "aria-label": options.title })
    .children(
      SectionHeader(h, {
        actions: options.actions,
        status: options.status,
        title: options.title,
      }),
      PanelBody(h).children(options.children)
    );

export interface CardOptions<M> {
  readonly actions?: Input<M> | undefined;
  readonly children: Input<M>;
  readonly status?: Input<M> | undefined;
  readonly title?: string | undefined;
}

// The lighter sibling: tiled content that may carry a header but does
// not need one. Without a title it is a plain group, not a landmark.
export const Card = <M>(h: Html.H<M>, options: CardOptions<M>) => {
  const labelled =
    options.title === undefined ? {} : { "aria-label": options.title };
  return h.article
    .class("panel")
    .attrs(labelled)
    .children(
      options.title === undefined
        ? null
        : SectionHeader(h, {
            actions: options.actions,
            status: options.status,
            title: options.title,
          }),
      PanelBody(h).children(options.children)
    );
};
