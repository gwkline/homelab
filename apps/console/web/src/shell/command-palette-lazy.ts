import { Component } from "effect/ui";

export const CommandPaletteLazy = Component.lazy("CommandPalette", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded palette.
  import("./command-palette.ts").then((module) => module.CommandPaletteLive)
);
