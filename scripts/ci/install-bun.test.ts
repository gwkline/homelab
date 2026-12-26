import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, it } from "@effect/vitest";

const root = mkdtempSync(path.join(tmpdir(), "install-bun-test-"));
const script = path.join(root, "scripts/ci/install-bun.sh");
const tarball = path.join(root, "bun.tgz");
const githubPath = path.join(root, "github-path");

const install = (integrity: string) => {
  writeFileSync(
    path.join(root, ".github/bun-cli/package-lock.json"),
    JSON.stringify({
      packages: {
        "node_modules/@oven/bun-linux-x64": {
          integrity,
          resolved: `file://${tarball}`,
        },
      },
    })
  );
  writeFileSync(githubPath, "");
  return spawnSync("bash", [script], {
    encoding: "utf-8",
    env: { ...process.env, GITHUB_PATH: githubPath, RUNNER_TEMP: root },
  });
};

beforeAll(() => {
  for (const directory of ["scripts/ci", ".github/bun-cli", "package/bin"]) {
    mkdirSync(path.join(root, directory), { recursive: true });
  }
  copyFileSync(new URL("install-bun.sh", import.meta.url), script);
  writeFileSync(path.join(root, "package/bin/bun"), "#!/bin/sh\necho ok\n", {
    mode: 0o755,
  });
  spawnSync("tar", ["-czf", tarball, "-C", root, "package"]);
});

afterAll(() => rmSync(root, { force: true, recursive: true }));

it("installs the tarball whose integrity the lockfile pins", () => {
  const digest = createHash("sha512")
    .update(readFileSync(tarball))
    .digest("base64");
  expect(install(`sha512-${digest}`).status).toBe(0);
  expect(readFileSync(githubPath, "utf-8")).toBe(`${root}/bun\n`);
  expect(spawnSync(`${root}/bun/bunx`, { encoding: "utf-8" }).stdout).toBe(
    "ok\n"
  );
});

it("rejects a tarball that does not match the lockfile", () => {
  const result = install("sha512-bad");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("lockfile pins sha512-bad");
  expect(readFileSync(githubPath, "utf-8")).toBe("");
});
