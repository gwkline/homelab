import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Option } from "effect";
import { assert } from "vitest";

import {
  factoryMedicMarker,
  factoryProtectedPaths,
  verifyFor,
} from "../src/factory-helpers.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const factoryLibDir = `${root}/apps/factory/lib`;

const shell = (command, env = {}) =>
  execFileSync("sh", ["-c", command], {
    encoding: "utf-8",
    env: { ...process.env, FACTORY_LIB_DIR: factoryLibDir, ...env },
  });

const shellProtectedPaths = (input) =>
  shell(
    '. "$FACTORY_LIB_DIR/factory.sh"; printf \'%s\' "$PATHS" | factory_protected_paths',
    { PATHS: input }
  );

const shellVerifyFor = (repo) =>
  shell(
    `. "$FACTORY_LIB_DIR/factory.sh"; ${repo === undefined ? "verify_for" : 'verify_for "$REPO"'}`,
    repo === undefined ? {} : { REPO: repo }
  );

const shellMedicMarker = (headSha, state) => {
  const call = [
    '. "$FACTORY_LIB_DIR/factory.sh"; factory_medic_marker',
    ...(headSha === undefined ? [] : [`"$SHA"`]),
    ...(state === undefined ? [] : [`"$STATE"`]),
  ].join(" ");
  return shell(call, {
    ...(headSha === undefined ? {} : { SHA: headSha }),
    ...(state === undefined ? {} : { STATE: state }),
  });
};

it("matches protected path classification, order, duplicates, case, and near misses", () => {
  const input = [
    "README.md",
    ".github/workflows/ci.yml",
    "apps/factory/reviewer/review.sh",
    ".github/workflows/ci.yml",
    "apps/factory/collector/config.ts",
    "apps/factory/lib/factory.sh",
    "apps/factory/worker/entrypoint.sh",
    "renovate.json",
    "packages/domain/src/factory-helpers.ts",
    "packages/process/src/process.ts",
    "package.json",
    "package-lock.json",
    "apps/hermes/package.json",
    "apps/hermes/package.json.md",
    "packages/api/package.json",
    "packages/domain-extra/src/index.ts",
    "packages/process-extra/src/index.ts",
    "apps/console/package-lock.json",
    "package.json.md",
    "package-lock.json.md",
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
    "apps/factory/lib/factory.sh",
    "renovate.json",
    "packages/domain/src/factory-helpers.ts",
    "packages/process/src/process.ts",
    "package.json",
    "package-lock.json",
    "apps/hermes/package.json",
    "",
  ].join("\n");

  assert.equal(factoryProtectedPaths(input), expected);
  assert.equal(shellProtectedPaths(input), expected);
  assert.equal(factoryProtectedPaths(input), shellProtectedPaths(input));
  assert.equal(factoryProtectedPaths(), "");
  assert.equal(shellProtectedPaths(""), "");
  assert.equal(
    factoryProtectedPaths("\napps/factory/lib/../reviewer/file\n"),
    "apps/factory/lib/../reviewer/file\n"
  );
});

it("preserves verify_for substring matching, precedence, missing input, and exact inert command bytes", () => {
  const homelabCommand =
    'for f in $(git diff --name-only HEAD -- \'*.sh\'); do shellcheck -s sh "$f" 2>/dev/null || dash -n "$f" || exit 1; done; echo verify-ok\n';
  const cases = [
    ["gwkline/launchpad", "cargo check --workspace --all-targets\n"],
    ["owner/homelab", homelabCommand],
    [
      "contains-launchpad-and-homelab",
      "cargo check --workspace --all-targets\n",
    ],
    ["notlaunchpad", "cargo check --workspace --all-targets\n"],
    ["HOMELAB", "\n"],
    [undefined, "\n"],
  ];

  for (const [repo, expected] of cases) {
    assert.equal(verifyFor(repo), expected);
    assert.equal(shellVerifyFor(repo), expected);
    assert.equal(verifyFor(repo), shellVerifyFor(repo));
  }
});

it("matches medic marker bytes and exposes required-argument failures as None", () => {
  const expected = "factory:medic:abc123:failed";
  assert.equal(
    Option.getOrNull(factoryMedicMarker("abc123", "failed")),
    expected
  );
  assert.equal(shellMedicMarker("abc123", "failed"), expected);

  const oddState = " queued\nraw ";
  const oddExpected = `factory:medic:sha:${oddState}`;
  assert.equal(
    Option.getOrNull(factoryMedicMarker("sha", oddState)),
    oddExpected
  );
  assert.equal(shellMedicMarker("sha", oddState), oddExpected);

  for (const [sha, state] of [
    [undefined, "failed"],
    ["", "failed"],
    ["sha", undefined],
    ["sha", ""],
  ]) {
    assert.equal(Option.isNone(factoryMedicMarker(sha, state)), true);
    assert.throws(() => shellMedicMarker(sha, state));
  }
});
