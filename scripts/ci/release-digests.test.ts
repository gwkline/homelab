import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const ops = "ghcr.io/example/repo/ops";
const worker = "ghcr.io/example/repo/worker";
const revision = "c".repeat(40);
const base = "a".repeat(40);
const baseRecord = `release-${base}-20-1`;
const record = `release-${revision}-30-2`;
const inherited = `sha256:${"1".repeat(64)}`;
const fresh = `sha256:${"2".repeat(64)}`;
const freshOps = `sha256:${"3".repeat(64)}`;
const script = fileURLToPath(new URL("release-digests.ts", import.meta.url));

it.each([
  { scenario: "published", status: 0, writes: true },
  { scenario: "no-images", status: 0, writes: true },
  { scenario: "already-bound", status: 0, writes: false },
  { scenario: "full-rebuild", status: 0, writes: true },
  { scenario: "incomplete-full-rebuild", status: 1, writes: false },
  { scenario: "legacy-base", status: 0, writes: true },
  { scenario: "missing-base-map", status: 1, writes: false },
  { scenario: "missing-staged-digest", status: 1, writes: false },
])("binds the release: $scenario", ({ scenario, status, writes }) => {
  const temp = mkdtempSync(path.join(tmpdir(), "release-digests-"));
  try {
    const trace = path.join(temp, "trace");
    writeFileSync(trace, "");
    const bindPath = path.join(temp, "staged", "digest-worker");
    const shim = `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const args = process.argv.slice(2);
const tool = basename(process.argv[1]);
const scenario = process.env.SCENARIO;
appendFileSync(process.env.TRACE, JSON.stringify([tool, ...args]) + "\\n");
if (tool === "git") {
  if (args[0] === "ls-tree") {
    if (scenario !== "legacy-base") console.log("scripts/ci/release-digests.ts");
  } else {
    console.log("${base}");
  }
} else if (tool === "gh") {
  console.log(JSON.stringify([{event: "push", headSha: "${base}"}]));
} else if (args[2] === "inspect") {
  const ref = args.at(-1);
  if (ref.endsWith(":sha-aaaaaaa") && scenario === "legacy-base") {
    console.log("${inherited}");
  } else if ((ref.endsWith(":${baseRecord}") && ["published", "no-images", "missing-staged-digest"].includes(scenario)) || (ref.endsWith(":${record}") && scenario === "already-bound") || (ref.endsWith(":release-${revision}-30-1") && scenario.endsWith("full-rebuild"))) {
    console.log(JSON.stringify({annotations: {
      "io.homelab.release.revision": ref.split("release-")[1].slice(0, 40),
      "io.homelab.release.digests": JSON.stringify({"${ops}": "${inherited}", "${worker}": "${inherited}"})
    }}));
  } else {
    console.error(ref + ": not found");
    process.exit(1);
  }
} else if (args[2] !== "create") {
  process.exit(2);
}
`;
    for (const tool of ["docker", "git", "gh"]) {
      writeFileSync(path.join(temp, tool), shim, { mode: 0o755 });
    }
    if (scenario !== "missing-staged-digest" && scenario !== "no-images") {
      mkdirSync(bindPath, { recursive: true });
      writeFileSync(path.join(bindPath, "digest"), fresh);
    }
    if (scenario === "full-rebuild") {
      const opsPath = path.join(temp, "staged", "digest-ops");
      mkdirSync(opsPath, { recursive: true });
      writeFileSync(path.join(opsPath, "digest"), freshOps);
    }
    const fullRebuild = scenario.endsWith("full-rebuild");
    const allImages = '[{"name":"ops"},{"name":"worker"}]';
    const scopedImages =
      scenario === "no-images" ? "[]" : '[{"name":"worker"}]';
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf-8",
      env: {
        ALL_IMAGES_JSON: allImages,
        GITHUB_REPOSITORY: "example/repo",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_RUN_ID: "30",
        IMAGES_JSON: fullRebuild ? allImages : scopedImages,
        PATH: `${temp}:${process.env.PATH}`,
        RELEASE_BASE: fullRebuild ? "" : base,
        RELEASE_BASE_RECORD:
          fullRebuild || scenario === "legacy-base" ? "" : baseRecord,
        RELEASE_SHA: revision,
        RUNNER_TEMP: temp,
        SCENARIO: scenario,
        TRACE: trace,
      },
    });
    expect(result.status, result.stderr).toBe(status);
    const invocations = readFileSync(trace, "utf-8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((value) => JSON.parse(value));
    const create = invocations.find((args) => args.includes("create"));
    if (writes) {
      const opsDigest = fullRebuild ? freshOps : inherited;
      expect(create?.slice(-3)).toEqual([
        "--tag",
        `${ops}:${record}`,
        `${ops}@${opsDigest}`,
      ]);
      expect(create).toContain(
        `index:io.homelab.release.digests=${JSON.stringify({ [ops]: opsDigest, [worker]: scenario === "no-images" ? inherited : fresh })}`
      );
    } else {
      expect(create).toBeUndefined();
    }
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
});
