// The Tabs primitive: one tablist whose active tab's panel is drawn. The
// ARIA, the ids, the roving focus and the arrow keys come from the Effect
// kit; this file supplies the class names and the panel content. Selection
// is the caller's model: the component receives the active value and emits
// `onSelect`, and the decision to turn that into a navigation belongs to
// the page, never here.
import type { Html } from "effect/ui/html";
import { Tabs as KitTabs } from "effect/ui/kit";
import type { Input } from "effect/ui/View";

import "./tabs.css";

export interface TabItem<M> {
  // Names the tab and its panel; the kit derives the ids from it.
  readonly value: string;
  readonly label: string;
  readonly content: Input<M>;
  // A disabled tab keeps its place and its focus but never selects.
  readonly disabled?: boolean | undefined;
}

export interface TabsOptions<M> {
  // The active tab's value, owned by the caller's model.
  readonly active: string;
  readonly tabs: readonly TabItem<M>[];
  // Absent when the caller only renders a fixed selection, as a gallery
  // specimen does.
  readonly onSelect?: ((value: string) => M | undefined) | undefined;
}

export const Tabs = <M>(h: Html.H<M>, options: TabsOptions<M>) =>
  KitTabs(h, {
    onEmit: {
      Selected: ({ value }) => options.onSelect?.(value),
    },
    props: {
      tabs: options.tabs.map((tab) =>
        tab.disabled === true
          ? { disabled: true, value: tab.value }
          : { value: tab.value }
      ),
      value: options.active,
    },
    view: (tabs) =>
      tabs.root(h.div.class("tabs")).children(
        tabs
          .list(h.div.class("tablist"))
          .children(
            options.tabs.map((tab) =>
              tabs
                .tab({ element: h.button.class("tab"), value: tab.value })
                .children(tab.label)
            )
          ),
        options.tabs.map((tab) =>
          tabs
            .panel({ element: h.div.class("tab-panel"), value: tab.value })
            ?.children(tab.content)
        )
      ),
  });
