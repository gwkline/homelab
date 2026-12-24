import { ConsoleAction } from "@homelab/api/console-action";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { AppRoute } from "./registry/routes.ts";
import { ChatTab } from "./shell/workspace-state.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ActionDismissed: {},
  ActionPicked: { action: ConsoleAction },
  ChangedRoute: { route: AppRoute },
  ChatOpened: {},
  ChatTabSelected: { tab: ChatTab },
  CloseMobileMenu: {},
  ClosePalette: {},
  OpenPalette: { recovery: Schema.Boolean },
  PaletteMove: { count: Schema.Finite, delta: Schema.Finite },
  PalettePick: { route: AppRoute },
  PaletteQuery: { value: Schema.String },
  ToggleChat: {},
  ToggleMobileMenu: {},
  ToggleWorkspace: {},
});
