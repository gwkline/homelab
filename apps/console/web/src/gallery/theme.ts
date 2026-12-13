// The Theme gallery entry: the three preferences, each resolved against
// both system faces so light and dark sit side by side. Every specimen
// carries its own data-theme — the attribute the tokens key on — so the
// face proves the resolver rather than the shell's one toggle. The
// toggle specimens carry no handler: a specimen shows a state, it does
// not run a page.
import type { ThemeKind, ThemePreference } from "@homelab/design/Theme";
import {
  resolveTheme,
  themeKinds,
  themePreferenceLabel,
  themePreferences,
  ThemeToggle,
} from "@homelab/design/Theme";
import type { Html } from "effect/ui/html";

export const ThemeGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Theme" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Theme")),
      h.div.class("panel-body").children(
        h.p
          .class("muted")
          .children(
            "Three preferences: follow reads the system's preference, light and dark override it. The initial value is resolved before mount, so the first paint is already the right theme. Each specimen carries its own data-theme, so both faces show side by side."
          ),
        h.div.class("theme-faces").children(
          themeKinds.map((system: ThemeKind) =>
            h.div
              .attrs({ "data-theme": system })
              .class("theme-face")
              .children(
                h.p.class("muted").children(`System prefers ${system}`),
                themePreferences.map((preference: ThemePreference) =>
                  h.div
                    .attrs({
                      "data-theme": resolveTheme(preference, system),
                      "data-theme-preference": preference,
                    })
                    .class("theme-specimen")
                    .children(
                      h.span
                        .class("muted")
                        .children(
                          `${themePreferenceLabel(preference)} → ${resolveTheme(preference, system)}`
                        ),
                      ThemeToggle(h, { preference })
                    )
                )
              )
          )
        )
      )
    );
