import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import manifest from "../package.json" with { type: "json" };

it("selects every test file that can use live Postgres", () => {
  const cwd = path.join(import.meta.dirname, "..");
  const markers = [["DATABASE", "URL"].join("_"), ["live", "db"].join("-")];
  const files = globSync("**/*.test.ts", {
    cwd,
    exclude: ["**/node_modules/**", "**/dist/**"],
  }).filter((file) => {
    const source = readFileSync(path.join(cwd, file), "utf-8");
    return markers.some((marker) => source.includes(marker));
  });
  const selected = manifest.scripts["test:pg"]
    .split(/\s+/u)
    .filter((arg) => arg.endsWith(".test.ts"));
  expect(selected.toSorted()).toEqual(files.toSorted());
});
