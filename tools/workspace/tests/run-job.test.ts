import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../src/run-job.ts", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const fixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), "ops-job-"));
  roots.push(root);
  const run = (env: NodeJS.ProcessEnv) =>
    spawnSync(process.execPath, [entry], {
      encoding: "utf-8",
      env: {
        DATA_DIR: root,
        HOME: root,
        PATH: `${root}:${process.env.PATH}`,
        ...env,
      },
      input: "from stdin\n",
    });
  return { root, run };
};

it.each([undefined, ""])(
  "rejects JOB_COMMAND=%s after syncing",
  (JOB_COMMAND) => {
    const { root, run } = fixture();
    const result = run(JOB_COMMAND === undefined ? {} : { JOB_COMMAND });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("JOB_COMMAND is required\n");
    expect(existsSync(path.join(root, "repos"))).toBe(true);
  }
);

it.each([0, 37])(
  "passes inherited stdio and returns shell status %i",
  (status) => {
    const { run } = fixture();
    const command = `cat; printf 'from stderr\\n' >&2; exit ${status}`;
    const result = run({ JOB_COMMAND: command });
    expect(result.status).toBe(status);
    expect(result.stdout).toBe(
      `[job] starting: ${command}\nfrom stdin\n[job] exited with status ${status}\n`
    );
    expect(result.stderr).toBe("from stderr\n");
  }
);

it("exports Git auth to repo sync and the job, and continues after a clone failure", () => {
  const { root, run } = fixture();
  writeFileSync(
    path.join(root, "git"),
    '#!/bin/sh\ntest -x "$GIT_ASKPASS" || exit 99\nprintf "git %s\\n" "$1" >&2\nexit 1\n',
    { mode: 0o700 }
  );
  const command = 'test -x "$GIT_ASKPASS"';
  const url = "https://example.test/repo.git";
  const result = run({
    GITHUB_TOKEN: "test-fixture",
    JOB_COMMAND: command,
    TMPDIR: root,
    WORKSPACE_REPOS: url,
  });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("git clone\n");
  expect(result.stdout).toBe(
    `[workspace] cloning ${url}\n[workspace] ERROR: clone failed for ${url} (private? check the github-token secret)\n[job] starting: ${command}\n[job] exited with status 0\n`
  );
});

it("reports the shell status when the job terminates by signal", () => {
  const { run } = fixture();
  const result = run({ JOB_COMMAND: "kill -TERM $$" });
  expect(result.status).toBe(143);
  expect(result.stdout).toBe(
    "[job] starting: kill -TERM $$\n[job] exited with status 143\n"
  );
});
