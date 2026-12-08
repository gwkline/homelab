// The tokens are the design contract: both themes define the same set,
// so any token the UI uses exists whether the panel is light or dark.
import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { assert } from "vitest";

const tokensCss = readFileSync(
  new URL("../src/tokens.css", import.meta.url),
  "utf-8"
);

const tokenNames = (block: string): readonly string[] => {
  const names: string[] = [];
  for (const match of block.matchAll(/--(?<name>[\w-]+):/gu)) {
    if (match.groups?.name !== undefined) {
      names.push(match.groups.name);
    }
  }
  return names.toSorted();
};

const darkStart = tokensCss.indexOf('[data-theme="dark"]');
// The motion block that follows is theme-independent, so it ends the
// dark block.
const motionStart = tokensCss.indexOf("--dur-fast");
const lightBlock = tokensCss.slice(0, darkStart);
const darkBlock = tokensCss.slice(darkStart, motionStart);

it("the dark theme overrides only tokens the light theme defines", () => {
  const light = new Set(tokenNames(lightBlock));
  for (const name of tokenNames(darkBlock)) {
    assert.include(light, name, `dark-only token --${name}`);
  }
});

it("motion tokens exist once, shared by both themes", () => {
  assert.include(tokensCss, "--dur-fast");
  assert.include(tokensCss, "--dur-base");
  assert.include(tokensCss, "--ease");
});

it("reduced motion collapses the durations to zero", () => {
  const reduced = tokensCss.slice(tokensCss.indexOf("prefers-reduced-motion"));
  assert.include(reduced, "--dur-fast: 0ms");
  assert.include(reduced, "--dur-base: 0ms");
});
