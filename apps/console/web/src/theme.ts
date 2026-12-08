// The theme: one hosted provider, app-wide. The entry resolves the saved
// theme from local storage into the root's props before mount (the auth
// example's session pattern), the provider owns it after that, and every
// change writes back through the store so the panel reopens as it closed.
import { Effect, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command, Component, UiSchema } from "effect/ui";

export const ThemeKind = Schema.Literals(["light", "dark"]);
export type ThemeKind = typeof ThemeKind.Type;

export const ThemeMessage = UiSchema.TaggedEnum({
  PressedThemeToggle: {},
});

const THEME_KEY = "console.theme";

// What a change must do besides the model: persist it and apply it to the
// document, so the tokens flip the moment the button is pressed.
class SaveTheme extends Command.Service<SaveTheme>()("console/SaveTheme", {
  args: { theme: ThemeKind },
  success: Schema.Void,
}) {
  // The store write can fail only on a full or blocked local storage; a
  // theme that failed to persist is still applied to the document.
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      return ({ theme }: { readonly theme: ThemeKind }) =>
        Effect.andThen(
          Effect.sync(() => {
            document.documentElement.dataset.theme = theme;
          }),
          Effect.ignore(store.set(THEME_KEY, theme))
        );
    })
  );
}

export const Theme = Component.define({
  message: ThemeMessage,
  model: ThemeKind,
  name: "Theme",
  props: Schema.Struct({ theme: ThemeKind }),
  shares: { receives: ["PressedThemeToggle"], value: ({ model }) => model },
}).make({
  init: ($) => $.props.theme,
  update: {
    PressedThemeToggle: ($) =>
      $.model === "light"
        ? $.set("dark").run(
            SaveTheme.make({ theme: "dark" }).pipe(Command.asNoop)
          )
        : $.set("light").run(
            SaveTheme.make({ theme: "light" }).pipe(Command.asNoop)
          ),
  },
});

// The entry calls this before mount: the theme the panel closed in.
// Called once before mount, in the entry's own scope.
export const savedTheme: Effect.Effect<
  ThemeKind,
  KeyValueStore.KeyValueStoreError,
  KeyValueStore.KeyValueStore
> = Effect.map(
  Effect.flatMap(KeyValueStore.KeyValueStore, (store) => store.get(THEME_KEY)),
  (saved) => (saved === "dark" ? "dark" : "light")
);

export const ThemeLayers = SaveTheme.layer;
