// Characterisation of apps/shared/workspace-lib.sh before the port. No test
// file existed for the shell library, so these assertions pin the behaviour
// the new code must keep: which token source wins, what the askpass helper
// prints, that the credential helper reads the token file at use time, and
// how repo sync clones, pulls and keeps a copy on failure. They run the old
// file itself, so a change to it that the port did not follow fails here.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, assert, it } from "vitest";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

interface Fixture {
  readonly bin: string;
  readonly cloneExit: string;
  readonly configValue: string;
  readonly data: string;
  readonly env: NodeJS.ProcessEnv;
  readonly gitLog: string;
  readonly home: string;
  readonly root: string;
}

const fakeGit = `#!/bin/sh
printf '%s\\n' "$*" >> "$GIT_LOG"
case "$1" in
  config) printf '%s' "$4" > "$GIT_CONFIG_VALUE"; exit "\${GIT_CONFIG_EXIT:-0}" ;;
  clone) exit "\${GIT_CLONE_EXIT:-0}" ;;
  -C) exit "\${GIT_PULL_EXIT:-0}" ;;
esac
exit 0
`;

const makeFixture = (): Fixture => {
  const root = mkdtempSync(path.join(tmpdir(), "workspace-lib-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  const data = path.join(root, "data");
  const gitLog = path.join(root, "git.log");
  const configValue = path.join(root, "config-value");
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(path.join(bin, "git"), fakeGit, { mode: 0o755 });
  chmodSync(path.join(bin, "git"), 0o755);
  return {
    bin,
    cloneExit: "0",
    configValue,
    data,
    env: {
      DATA_DIR: data,
      GIT_CONFIG_VALUE: configValue,
      GIT_LOG: gitLog,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
    },
    gitLog,
    home,
    root,
  };
};

const OLD = path.join(
  import.meta.dirname,
  "../../../apps/shared/workspace-lib.sh"
);

const runOld = (fixture: Fixture, script: string): string => {
  const result = spawnSync("sh", ["-c", `. '${OLD}'\n${script}`], {
    encoding: "utf-8",
    env: fixture.env,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

const logOf = (fixture: Fixture): string[] =>
  existsSync(fixture.gitLog)
    ? readFileSync(fixture.gitLog, "utf-8").trim().split("\n").filter(Boolean)
    : [];

const askpassOf = (output: string): string => {
  const match = /^askpass=(?<path>.*)$/mu.exec(output);
  assert.isNotNull(match);
  return match.groups?.["path"] ?? "";
};

it("no token source leaves GIT_ASKPASS unset and runs no git", () => {
  const fixture = makeFixture();
  const output = runOld(
    fixture,
    "setup_git_auth\nprintf 'askpass=%s\\n' \"${GIT_ASKPASS-}\""
  );
  assert.equal(askpassOf(output), "");
  assert.deepEqual(logOf(fixture), []);
});

it("an environment token becomes a 0700 askpass helper and no git config", () => {
  const fixture = makeFixture();
  const env = { ...fixture.env, GITHUB_TOKEN: "env-token" };
  const result = spawnSync(
    "sh",
    ["-c", `. '${OLD}'\nsetup_git_auth\nprintf 'askpass=%s\\n' "$GIT_ASKPASS"`],
    { encoding: "utf-8", env }
  );
  assert.equal(result.status, 0, result.stderr);
  const askpass = askpassOf(result.stdout);
  assert.notEqual(askpass, "");
  assert.equal(statSync(askpass).mode % 0o1000, 0o700);

  const asPassword = spawnSync(
    "sh",
    [askpass, "Password for 'https://x@github.com':"],
    {
      encoding: "utf-8",
    }
  );
  assert.equal(asPassword.stdout, "env-token\n");
  const asUsername = spawnSync(
    "sh",
    [askpass, "Username for 'https://github.com':"],
    {
      encoding: "utf-8",
    }
  );
  assert.equal(asUsername.stdout, "x-access-token\n");
  assert.deepEqual(logOf(fixture), []);
});

it("a token file wins over the environment and installs a lazy credential helper", () => {
  const fixture = makeFixture();
  const tokenFile = path.join(fixture.root, "github-token");
  writeFileSync(tokenFile, "file-token\n");
  const env = {
    ...fixture.env,
    GITHUB_TOKEN: "env-token",
    GITHUB_TOKEN_FILE: tokenFile,
  };
  const result = spawnSync(
    "sh",
    ["-c", `. '${OLD}'\nsetup_git_auth\nprintf 'askpass=%s\\n' "$GIT_ASKPASS"`],
    { encoding: "utf-8", env }
  );
  assert.equal(result.status, 0, result.stderr);
  const askpass = askpassOf(result.stdout);
  const asPassword = spawnSync("sh", [askpass, "Password:"], {
    encoding: "utf-8",
  });
  assert.equal(asPassword.stdout, "file-token\n");

  assert.deepEqual(logOf(fixture), [
    `config --global credential.https://github.com.helper !f() { echo username=x-access-token; echo password=$(cat "${tokenFile}"); }; f`,
  ]);
  const helper = readFileSync(fixture.configValue, "utf-8");
  assert.include(helper, tokenFile);
  const first = spawnSync("sh", ["-c", helper.replace(/^!/u, "")], {
    encoding: "utf-8",
  });
  assert.equal(first.stdout, "username=x-access-token\npassword=file-token\n");
  writeFileSync(tokenFile, "rotated\n");
  const second = spawnSync("sh", ["-c", helper.replace(/^!/u, "")], {
    encoding: "utf-8",
  });
  assert.equal(second.stdout, "username=x-access-token\npassword=rotated\n");
});

it("an empty token file suppresses the environment token", () => {
  const fixture = makeFixture();
  const tokenFile = path.join(fixture.root, "github-token");
  writeFileSync(tokenFile, "\n\n");
  const env = {
    ...fixture.env,
    GITHUB_TOKEN: "env-token",
    GITHUB_TOKEN_FILE: tokenFile,
  };
  const result = spawnSync(
    "sh",
    ["-c", `. '${OLD}'\nsetup_git_auth\nprintf 'askpass=%s\\n' "$GIT_ASKPASS"`],
    { encoding: "utf-8", env }
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(askpassOf(result.stdout), "");
});

it("a writer token file becomes GH_TOKEN; absence leaves it alone", () => {
  const fixture = makeFixture();
  const writer = path.join(fixture.root, "writer-token");
  writeFileSync(writer, "writer-token\n");
  const withWriter = spawnSync(
    "sh",
    ["-c", `. '${OLD}'\nsetup_gh_cli\nprintf 'gh=%s\\n' "\${GH_TOKEN-}"`],
    {
      encoding: "utf-8",
      env: { ...fixture.env, GITHUB_WRITER_TOKEN_FILE: writer },
    }
  );
  assert.equal(withWriter.status, 0, withWriter.stderr);
  assert.include(withWriter.stdout, "gh=writer-token");
  const without = spawnSync(
    "sh",
    ["-c", `. '${OLD}'\nsetup_gh_cli\nprintf 'gh=%s\\n' "\${GH_TOKEN-}"`],
    { encoding: "utf-8", env: { ...fixture.env, GH_TOKEN: "pre-set" } }
  );
  assert.equal(without.status, 0, without.stderr);
  assert.include(without.stdout, "gh=pre-set");
});

it("sync_repos creates the repos directory and clones every missing repo", () => {
  const fixture = makeFixture();
  const env = {
    ...fixture.env,
    WORKSPACE_REPOS:
      "https://example.test/alpha.git  https://example.test/beta",
  };
  const result = spawnSync("sh", ["-c", `. '${OLD}'\nsync_repos`], {
    encoding: "utf-8",
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.include(
    result.stdout,
    "[workspace] cloning https://example.test/alpha.git"
  );
  assert.include(
    result.stdout,
    "[workspace] cloning https://example.test/beta"
  );
  assert.deepEqual(logOf(fixture), [
    `clone https://example.test/alpha.git ${path.join(fixture.data, "repos", "alpha")}`,
    `clone https://example.test/beta ${path.join(fixture.data, "repos", "beta")}`,
  ]);
});

it("sync_repos pulls an existing repo and keeps it on a pull failure", () => {
  const fixture = makeFixture();
  const alpha = path.join(fixture.data, "repos", "alpha");
  mkdirSync(path.join(alpha, ".git"), { recursive: true });
  const ok = spawnSync("sh", ["-c", `. '${OLD}'\nsync_repos`], {
    encoding: "utf-8",
    env: { ...fixture.env, WORKSPACE_REPOS: "https://example.test/alpha.git" },
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.include(ok.stdout, "[workspace] updating alpha");
  assert.deepEqual(logOf(fixture), [`-C ${alpha} pull --ff-only`]);

  rmSync(fixture.gitLog);
  const failed = spawnSync("sh", ["-c", `. '${OLD}'\nsync_repos`], {
    encoding: "utf-8",
    env: {
      ...fixture.env,
      GIT_PULL_EXIT: "1",
      WORKSPACE_REPOS: "https://example.test/alpha.git",
    },
  });
  assert.equal(failed.status, 0, failed.stderr);
  assert.include(
    failed.stdout,
    "[workspace] WARN: pull failed for alpha, keeping existing copy"
  );
  assert.isTrue(existsSync(path.join(alpha, ".git")));
});

it("sync_repos reports a failed clone without aborting the rest", () => {
  const fixture = makeFixture();
  const result = spawnSync("sh", ["-c", `. '${OLD}'\nsync_repos\nexit 0`], {
    encoding: "utf-8",
    env: {
      ...fixture.env,
      GIT_CLONE_EXIT: "1",
      WORKSPACE_REPOS: "https://example.test/alpha.git",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.include(
    result.stdout,
    "[workspace] ERROR: clone failed for https://example.test/alpha.git (private? check the github-token secret)"
  );
});
