import { assert, it } from "vitest";

import { parsePinned, pinnedPattern } from "../src/pinned.ts";

const digest = (n: number): string =>
  `sha256:${n.toString(16).padStart(64, "0")}`;

it("reduces git grep output to unique package/digest pairs", () => {
  const pinned = parsePinned(
    [
      `ghcr.io/gwkline/homelab/panel@${digest(1)}`,
      `ghcr.io/gwkline/homelab/panel@${digest(1)}`,
      `ghcr.io/gwkline/homelab/factory/worker@${digest(2)}`,
    ].join("\n"),
    "gwkline"
  );
  assert.deepEqual(pinned, [
    { digest: digest(2), package: "homelab/factory/worker" },
    { digest: digest(1), package: "homelab/panel" },
  ]);
});

it("ignores a digest published under another owner", () => {
  const pinned = parsePinned(
    `ghcr.io/someone/homelab/panel@${digest(1)}`,
    "gwkline"
  );
  assert.deepEqual(pinned, []);
});

it("matches a whole digest, not a truncated prefix", () => {
  const pinned = parsePinned(
    `ghcr.io/gwkline/homelab/panel@sha256:${"a".repeat(63)}`,
    "gwkline"
  );
  assert.deepEqual(pinned, []);
});

it("builds the git grep pattern from the owner", () => {
  assert.equal(
    pinnedPattern("gwkline"),
    "ghcr\\.io/gwkline/homelab/[a-z0-9/_-]+@sha256:[0-9a-f]{64}"
  );
});
