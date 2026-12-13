// The theme primitive: a page's theme as data in one of three preferences,
// and the one attribute the tokens key on. The primitive owns no storage
// and installs no listener — the page resolves the initial value before
// mount (so first paint is already correct) and wires the system read
// itself. What is shared here is the vocabulary, the resolver, the
// matchMedia query and the cycle, so every page spells a theme the same
// way.
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import { Button } from "../button/index.ts";

import "./theme.css";

// The three ways a page can choose its theme. "follow" defers to the
// system's preference; the other two are an explicit override the page
// persists however it likes.
export const themePreferences = ["follow", "light", "dark"] as const;
export const ThemePreference = Schema.Literals(themePreferences);
export type ThemePreference = typeof ThemePreference.Type;

// The two values the token blocks actually key on. A preference resolves
// to exactly one of these before anything renders.
export const themeKinds = ["light", "dark"] as const;
export const ThemeKind = Schema.Literals(themeKinds);
export type ThemeKind = typeof ThemeKind.Type;

// The matchMedia query the page wires when the preference is "follow".
// The primitive exposes it as data; it never calls matchMedia or adds a
// change listener, because the page owns that wiring (and its teardown).
export const systemThemeQuery = "(prefers-color-scheme: dark)";

// The shape a matchMedia result satisfies. Structural so a page passes
// its real MediaQueryList and a test passes a plain literal.
export interface SystemThemeRead {
  readonly matches: boolean;
}

// The one function the page calls to read the system's preference. It
// reads; it does not listen, so a change to the system setting only takes
// effect when the page re-wires and reports it.
export const readSystemTheme = (read: SystemThemeRead): ThemeKind =>
  read.matches ? "dark" : "light";

// Resolve a preference against the system's current value. The page calls
// this BEFORE mount and passes the result in, so the first render is the
// right theme and there is never a wrong-first guess to correct.
export const resolveTheme = (
  preference: ThemePreference,
  system: ThemeKind
): ThemeKind => (preference === "follow" ? system : preference);

// The toggle's order: follow → light → dark → follow. The primitive does
// not keep the preference, so the page advances its own model with this
// pure step and sends whatever typed message it declared.
export const nextThemePreference = (
  preference: ThemePreference
): ThemePreference => {
  if (preference === "follow") {
    return "light";
  }
  if (preference === "light") {
    return "dark";
  }
  return "follow";
};

// What a preference is called to a reader. "follow" reads as "System"
// because that is what it actually does, not a fourth theme.
export const themePreferenceLabel = (preference: ThemePreference): string => {
  if (preference === "follow") {
    return "System";
  }
  return preference === "light" ? "Light" : "Dark";
};

// The rendered truth: one attribute on one element the caller names. The
// caller resolves the theme before mount and spreads this onto the
// element; the tokens then repaint that subtree in the resolved theme.
export const themeAttribute = (
  theme: ThemeKind
): { readonly "data-theme": ThemeKind } => ({ "data-theme": theme });

// The toggle control. It shows the current preference and emits the
// caller's typed message on press; the caller's update advances the cycle
// with nextThemePreference, so the primitive keeps no state. A gallery
// specimen omits the message and only shows the shape.
export interface ThemeToggleOptions<M> {
  readonly preference: ThemePreference;
  readonly onToggle?: M | undefined;
}

export const ThemeToggle = <M>(h: Html.H<M>, options: ThemeToggleOptions<M>) =>
  Button(h, {
    label: themePreferenceLabel(options.preference),
    onClick: options.onToggle,
    size: "sm",
    variant: "secondary",
  });
