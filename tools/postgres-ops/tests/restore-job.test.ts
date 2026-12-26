import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { restoreScript } from "../src/restore-job.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "restore-job-test-"));
  writeFileSync(path.join(dir, "psql"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(dir, "pg_restore"),
    '#!/bin/sh\nprintf "pg_restore %s\\n" "$@"\n[ "${FAIL_RESTORE:-}" != yes ]\n',
    { mode: 0o700 }
  );
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

const runRestore = (env: Record<string, string> = {}) =>
  spawnSync("/bin/sh", ["-eu", "-c", restoreScript, "pg-restore", dir], {
    encoding: "utf-8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      TARGET_DB: "scratch",
      ...env,
    },
  });

it("restores the newest completed dump by mtime, not name", () => {
  const newest = path.join(dir, "knowledge-a.dump");
  const older = path.join(dir, "knowledge-z.dump");
  const unfinished = path.join(dir, "knowledge-c.dump.tmp");
  writeFileSync(newest, "");
  writeFileSync(older, "");
  writeFileSync(unfinished, "");
  utimesSync(newest, 200, 200);
  utimesSync(older, 100, 100);
  const result = runRestore();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(
    `restoring ${newest} into scratch\npg_restore --exit-on-error\npg_restore --no-comments\npg_restore --dbname=scratch\npg_restore ${newest}\nrestore done\n`
  );
});

it("refuses to restore if no completed dump exists", () => {
  writeFileSync(path.join(dir, "knowledge-a.dump.tmp"), "");
  const result = runRestore();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("no knowledge dump found\n");
});

it("does not report success when pg_restore fails in the scratch database", () => {
  const completed = path.join(dir, "knowledge-a.dump");
  writeFileSync(completed, "");
  const result = runRestore({ FAIL_RESTORE: "yes" });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("pg_restore --dbname=scratch\n");
  expect(result.stdout).toContain(`pg_restore ${completed}\n`);
  expect(result.stdout).not.toContain("restore done");
});
