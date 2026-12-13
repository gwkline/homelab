// The Icon primitive and its sprite. The icons are vendored from
// Lucide (ISC) — see lucide.ts for the licence record. The sprite is
// rendered once by the shell; every Icon places a <use> into it, so an
// icon's markup exists exactly once per page no matter how often it
// appears. Colour is currentColor and the default size is 1em, so
// icons inherit colour and size from the tokens wherever they sit.
import type { Html } from "effect/ui/html";

import { lucideIcons } from "./lucide.ts";

export type IconName = keyof typeof lucideIcons & string;

const attrPairs = /(?<name>[a-z-]+)="(?<value>[^"]*)"/gu;

// Lucide's inner markup is a flat list of leaf elements (path, circle,
// rect, line), each self-closed with quoted attributes — parsed here
// into the element DSL once per sprite render.
const elementsOf = <M>(h: Html.H<M>, markup: string) => {
  const out = [];
  for (const element of markup.matchAll(
    /<(?<tag>[a-z]+)\s(?<attrs>[^>]*?)\/>/gu
  )) {
    const tag = element.groups?.tag ?? "";
    const attrs: Record<string, string> = {};
    for (const attr of (element.groups?.attrs ?? "").matchAll(attrPairs)) {
      attrs[attr.groups?.name ?? ""] = attr.groups?.value ?? "";
    }
    out.push(h.el(tag).attrs(attrs));
  }
  return out;
};

// The whole sprite: one hidden <svg> holding every icon's <symbol>.
// Render it once, near the root, before any Icon.
export const IconSprite = <M>(h: Html.H<M>) =>
  h
    .el("svg")
    .attrs({ "aria-hidden": "true", style: "display: none" })
    .children(
      Object.entries(lucideIcons).map(([name, markup]) =>
        h
          .el("symbol")
          .attrs({
            fill: "none",
            id: `icon-${name}`,
            stroke: "currentColor",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "stroke-width": "2",
            viewBox: "0 0 24 24",
          })
          .children(elementsOf(h, markup))
      )
    );

export interface IconOptions {
  // Screen readers hear the label; a decorative icon is hidden instead.
  readonly label?: string | undefined;
  readonly name: IconName;
  // The default (1em) inherits the surrounding text size, so the type
  // scale is the single source of icon sizes; an explicit size is the
  // exception, not the rule.
  readonly size?: string | undefined;
}

export const Icon = <M>(h: Html.H<M>, options: IconOptions) =>
  h
    .el("svg")
    .attrs({
      "aria-hidden": options.label === undefined ? "true" : undefined,
      "aria-label": options.label,
      class: "icon",
      height: options.size ?? "1em",
      role: options.label === undefined ? undefined : "img",
      width: options.size ?? "1em",
    })
    .children(h.el("use").attrs({ href: `#icon-${options.name}` }));
