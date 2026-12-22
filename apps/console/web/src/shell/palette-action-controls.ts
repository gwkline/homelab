import { Component } from "effect/ui";

export const PaletteActionControls = Component.lazy(
  "ActionControls",
  async () => {
    const { ActionControls } = await import("../action-controls.ts");
    return ActionControls;
  }
);
