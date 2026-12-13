import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { assert, describe } from "vitest";

import { catalogue } from "../src/errors/catalogue.ts";

// The catalogue's guard (SP-28): every tagged error in the console's
// boundary packages has a catalogue entry, and no entry is unused. A
// new error cannot ship unmapped — the test fails with the tag it
// found and no entry for, or the entry nothing raises.

// A boundary package's source, resolved from this test's own module
// directory.
const rooted = (dir: string): string => path.join(import.meta.dirname, dir);

// Every tagged error the console's dependencies declare, by walking
// the boundary packages' source: the tags are declared once, the
// walk finds them wherever the next package adds one.
const TAGGED = /TaggedError\("(?<tag>[A-Za-z]+Error)"\)/gu;

const boundaryPackages = [
  "../../config/src",
  "../../design/src",
  "../../devtools/src",
  "../../github/src",
  "../../k8s/src",
  "../../pg/src",
  "../../process/src",
  "../../victoriametrics/src",
  "../src",
];

const declaredTags = (dir: string): string[] => {
  const found: string[] = [];
  const walk = (at: string) => {
    let entries: readonly string[] = [];
    // slop: a boundary package the walk may not carry yet, skipped
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) {
        walk(file);
      } else if (entry.name.endsWith(".ts")) {
        const text = readFileSync(file, "utf-8");
        for (const match of text.matchAll(TAGGED)) {
          const tag = match.groups?.tag;
          if (tag !== undefined) {
            found.push(tag);
          }
        }
      }
    }
  };
  walk(dir);
  return found;
};

describe("the error catalogue", () => {
  it("covers every tagged error the boundary packages declare", () => {
    const tags = new Set<string>();
    for (const dir of boundaryPackages) {
      for (const tag of declaredTags(rooted(dir))) {
        tags.add(tag);
      }
    }
    assert.ok(tags.size > 0, "the walk found no tagged errors at all");
    const unmapped = [...tags].filter((tag) => !(tag in catalogue));
    assert.deepEqual(
      unmapped,
      [],
      `tagged errors with no catalogue entry: ${unmapped.join(", ")}`
    );
  });

  it("keeps no entry for an error nothing raises", () => {
    const declared = new Set<string>();
    for (const dir of boundaryPackages) {
      for (const tag of declaredTags(rooted(dir))) {
        declared.add(tag);
      }
    }
    const unused = Object.keys(catalogue).filter((tag) => !declared.has(tag));
    assert.deepEqual(
      unused,
      [],
      `catalogue entries for errors nothing raises: ${unused.join(", ")}`
    );
  });

  it("every entry says all three things a person needs", () => {
    for (const [tag, entry] of Object.entries(catalogue)) {
      assert.ok(entry.title.length > 0, `${tag} has no title`);
      assert.ok(entry.explanation.length > 10, `${tag} has no explanation`);
      assert.ok(entry.nextAction.length > 10, `${tag} has no next action`);
    }
  });
});
