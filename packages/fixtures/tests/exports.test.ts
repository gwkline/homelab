// The export maps of the client packages this package's servers are
// tested against: every entry must resolve to a file that exists.
// The tests import the clients by their production specifiers, and the
// vitest config aliases those specifiers to source (a runner-specific
// resolution quirk, recorded there); this test is what keeps the maps
// themselves honest — a renamed or removed file fails here, not three
// pages downstream.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { assert } from "vitest";

const packages = ["github", "k8s", "victoriametrics"] as const;

it("every client export maps to a file that exists", () => {
  for (const name of packages) {
    // A manifest read for a structural assertion, not a data flow —
    // there is no boundary to decode at.
    // slop: package.json is read raw on purpose
    const manifest = JSON.parse(
      readFileSync(
        fileURLToPath(new URL(`../../${name}/package.json`, import.meta.url)),
        "utf-8"
      )
    ) as { exports: Record<string, string> };
    assert.isDefined(manifest.exports, `${name} must declare exports`);
    for (const [specifier, target] of Object.entries(manifest.exports)) {
      const file = fileURLToPath(
        new URL(
          `../../${name}/${target.replace(/^\.\//u, "")}`,
          import.meta.url
        )
      );
      assert.isTrue(
        existsSync(file),
        `${name}${specifier} points at ${target}, which does not exist`
      );
    }
  }
});
