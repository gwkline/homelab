import { it } from "@effect/vitest";
import { Option } from "effect";
import { assert } from "vitest";

import {
  factoryMedicMarker,
  factoryProtectedPaths,
  verifyFor,
} from "../src/factory-helpers.ts";

it("preserves protected path classification, order, duplicates, case, and near misses", () => {
  const input = [
    "README.md",
    ".github/workflows/ci.yml",
    "apps/factory/reviewer/review.sh",
    ".github/workflows/ci.yml",
    "apps/factory/collector/config.ts",
    "apps/factory/lib/labels.json",
    "apps/factory/worker/entrypoint.sh",
    "renovate.json",
    "packages/domain/src/factory-helpers.ts",
    "packages/process/src/process.ts",
    "package.json",
    "bun.lock",
    "bunfig.toml",
    "apps/hermes/package.json",
    "packages/api/package.json",
    "packages/domain-extra/src/index.ts",
    "packages/process-extra/src/index.ts",
    "apps/console/bun.lock",
    "package.json.md",
    "bun.lock.md",
    "renovate.json.md",
    ".GITHUB/workflows/ci.yml",
    "apps/factory/reviewer",
    "apps/factory/reviewerish/file",
    "apps/factory/libx/file",
    "x/.github/workflows/ci.yml",
    "renovate.json\r",
  ].join("\n");
  const expected = [
    ".github/workflows/ci.yml",
    "apps/factory/reviewer/review.sh",
    ".github/workflows/ci.yml",
    "apps/factory/collector/config.ts",
    "apps/factory/lib/labels.json",
    "renovate.json",
    "packages/domain/src/factory-helpers.ts",
    "packages/process/src/process.ts",
    "package.json",
    "bun.lock",
    "bunfig.toml",
    "apps/hermes/package.json",
    "",
  ].join("\n");

  assert.equal(factoryProtectedPaths(input), expected);

  assert.equal(factoryProtectedPaths(), "");

  assert.equal(
    factoryProtectedPaths("\napps/factory/lib/../reviewer/file\n"),
    "apps/factory/lib/../reviewer/file\n"
  );
});

it("preserves verify_for substring matching, precedence, missing input, and exact inert command bytes", () => {
  const homelabCommand =
    'for f in $(git diff --name-only HEAD -- \'*.sh\'); do shellcheck -s sh "$f" 2>/dev/null || dash -n "$f" || exit 1; done; echo verify-ok\n';
  const cases: [string | undefined, string][] = [
    ["gwkline/launchpad", "cargo check --workspace --all-targets\n"],
    ["owner/homelab", homelabCommand],
    [
      "contains-launchpad-and-homelab",
      "cargo check --workspace --all-targets\n",
    ],
    ["notlaunchpad", "cargo check --workspace --all-targets\n"],
    ["HOMELAB", "\n"],
    ["someone/else", "\n"],
    [undefined, "\n"],
  ];

  for (const [repo, expected] of cases) {
    assert.equal(verifyFor(repo), expected);
  }
});

it("formats medic marker bytes and exposes required-argument failures as None", () => {
  const expected = "factory:medic:abc123:failed";
  assert.equal(
    Option.getOrNull(factoryMedicMarker("abc123", "failed")),
    expected
  );

  const oddState = " queued\nraw ";
  const oddExpected = `factory:medic:sha:${oddState}`;
  assert.equal(
    Option.getOrNull(factoryMedicMarker("sha", oddState)),
    oddExpected
  );

  for (const [sha, state] of [
    [undefined, "failed"],
    ["", "failed"],
    ["sha", undefined],
    ["sha", ""],
  ]) {
    assert.equal(Option.isNone(factoryMedicMarker(sha, state)), true);
  }
});
