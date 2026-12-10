// The shell's accessibility utilities. Each is the formal name for a
// convention the console already carried: `.sr-only` for text only assistive
// technology reads, and the shared `:focus-visible` ring. The skip link and
// the pure roving helper are the missing pieces. Nothing here listens for
// events or touches the DOM: the page wires the kit's key events, and
// `nextIndex` only answers where focus goes.
import type { Html } from "effect/ui/html";
import { ListNavigation } from "effect/ui/kit";
import type { Input } from "effect/ui/View";

// The ring every primitive inherits lives on `:focus-visible` in base.css;
// this class restores that same ring where a component resets its outline.
export const focusRingClass = "focus-ring";

// The existing screen-reader-only class, named once so callers stop
// spelling it by hand. The class stays what the rest of the shell uses.
export const visuallyHiddenClass = "sr-only";

export interface SkipLinkOptions {
  // The main landmark's id. The shell draws `<main id="main">`, so the
  // default lands there.
  readonly target?: string | undefined;
  readonly label?: string | undefined;
  // Draw the focused face without a focus event, so a screenshot can
  // archive what a keyboard user sees. A real page leaves this off.
  readonly defaultShown?: boolean | undefined;
}

// A real anchor placed before a page's content: it is the first Tab stop,
// stays off screen until focus, and says where it goes.
export const SkipLink = <M>(h: Html.H<M>, options: SkipLinkOptions = {}) =>
  h.a
    .class("skip-link")
    .attrs({
      "data-shown": options.defaultShown === true ? "" : undefined,
      href: options.target ?? "#main",
    })
    .children(options.label ?? "Skip to main content");

export interface VisuallyHiddenOptions<M> {
  readonly children: Input<M>;
}

// Text only assistive technology reads: clipped from the paint but still in
// the DOM, so an accessible name survives without a visible label.
export const VisuallyHidden = <M>(
  h: Html.H<M>,
  options: VisuallyHiddenOptions<M>
) => h.span.class(visuallyHiddenClass).children(options.children);

export interface RovingOptions {
  // The index focus is on, or -1 when the list has no focus yet.
  readonly at: number;
  // The last valid index: items.length - 1, or -1 for an empty list.
  readonly last: number;
  // The pressed key. Home, End and the arrows of the orientation move.
  readonly key: string;
  readonly orientation?: ListNavigation.Orientation | undefined;
  readonly rtl?: boolean | undefined;
  readonly loop?: ListNavigation.Loop | undefined;
}

// Where focus goes for a key press, or undefined when the key is not a
// navigation key. This is the kit's own ListNavigation arithmetic named for
// the shell, so a page never grows a second definition of the arrow order.
export const nextIndex = (options: RovingOptions): number | undefined =>
  ListNavigation.target(options.key, options);
