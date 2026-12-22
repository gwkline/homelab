import { Component } from "effect/ui";

export const PaletteActionControls = Component.lazy("ActionControls", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded controls.
  import("../action-controls.ts").then((module) => module.ActionControls)
);
