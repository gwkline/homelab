import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const { join } = path;

const entrypoint = fileURLToPath(new URL("../main.ts", import.meta.url));
const prepare = fileURLToPath(new URL("../prepare.sh", import.meta.url));
const image = process.env.WORKER_FIXTURE_IMAGE;
const skillsSync = fileURLToPath(
  new URL("../../../../tools/skills/dist/main.mjs", import.meta.url)
);
const token = "fixture-secret-token";
const brief = {
  run_id: "fixture-1",
  repository: "example/fixture",
  profile: "fixture",
  issue: {
    number: 1,
    title: "fixture task",
    body: "append a line to README.md",
  },
  constraints: ["minimal diff"],
  verify_command: "sh test.sh",
  knowledge: {
    status: "ok",
    error: null,
    namespace: "fixture-docs",
    service_run_ids: ["run_fixture"],
    queries: [
      {
        kind: "title",
        query: "fixture append a line to README.md",
        results: 1,
      },
    ],
    retrieval: {
      mode: "hybrid",
      top_k: 5,
      timeout_seconds: 5,
      budget_chars: 6000,
      max_chunks: 8,
      max_sources: 4,
      min_score: 0,
    },
    citations: [
      {
        id: "K1",
        chunk_id: "ch-fixture-1",
        document_id: "doc-fixture-1",
        title: "Fixture conventions",
        text: "Fixture convention: README edits append exactly one line and tests live in test.sh.",
        score: 0.0328,
        retrieved_by: ["title"],
        source: {
          kind: "file",
          source_id: "docs/conventions.md",
          path: "docs/conventions.md",
          url: null,
        },
        version: {
          version_id: "v1",
          commit: "abc123",
          created_at: "2026-09-01T00:00:00Z",
          status: "current",
        },
        anchors: [{ type: "heading", value: "Conventions" }],
      },
    ],
  },
};
const auth = '{"openrouter":{"key":"sk-fixture"}}';
const fixture = mkdtempSync(join(tmpdir(), "worker-fixture-"));
const bin = join(fixture, "bin");
const origin = join(fixture, "origin");
const cloneUrl = pathToFileURL(origin).href;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();
const shim = (name: string, script: string) =>
  writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${script}\n`, {
    mode: 0o755,
  });

before(() => {
  if (!image) {
    assert.doesNotThrow(
      () => accessSync(skillsSync, constants.R_OK),
      "build skills-sync first (npm --prefix tools/skills run build)"
    );
  }
  mkdirSync(origin);
  mkdirSync(bin);
  git(origin, "init", "-q", "-b", "main");
  writeFileSync(join(origin, "README.md"), "hello\n");
  writeFileSync(join(origin, "test.sh"), "true\n");
  git(origin, "add", "-A");
  git(
    origin,
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "-qm",
    "init"
  );
  shim(
    "fake-cli",
    `
cat > "\${PROMPT_DUMP:-/dev/null}"
if grep -q '\\[K1\\]' "\${PROMPT_DUMP:-/dev/null}"; then
  printf 'context-used: K99\\ncontext-used: K1, unknown\\n'
fi
echo "fixture agent: editing README.md"
echo "patched by fixture" >> README.md
`
  );
  shim(
    "slow-cli",
    `
trap 'echo stopped > "$AGENT_STOPPED"; exit 143' TERM
echo "partial edit" >> README.md
echo ready > "$AGENT_READY"
while :; do sleep 1; done
`
  );
  shim(
    "stray-cli",
    `
mkdir -p h1/.local/share/opencode .cursor/cache
printf 'sqlite' > h1/.local/share/opencode/opencode.db
printf 'wal' > h1/.local/share/opencode/opencode.db-wal
printf '{}' > .cursor/cache/state.json
echo "patched by fixture" >> README.md
`
  );
  shim(
    "commit-state-cli",
    `
mkdir -p h2/.cache/tool
printf 'blob' > h2/.cache/tool/state.bin
echo "patched by fixture" >> README.md
git add -f h2 README.md
git -c user.name=agent -c user.email=agent@localhost commit -qm "agent commit"
`
  );
  shim(
    "environ-cli",
    `
entry=$(awk '/^PPid:/ { print $2 }' "/proc/$PPID/status")
{
  if tr '\\0' '\\n' < "/proc/$entry/environ" | grep -qE '^(GH_TOKEN|GITHUB_TOKEN)='; then
    echo "entrypoint: token"
  else
    echo "entrypoint: clean"
  fi
  if env | grep -qE '^(GH_TOKEN|GITHUB_TOKEN|GITHUB_TOKEN_FILE|CLONE_URL)='; then
    echo "agent: token"
  else
    echo "agent: clean"
  fi
  echo "entrypoint pid: $entry"
} > "$ENVIRON_DUMP"
echo "patched by fixture" >> README.md
`
  );
  shim("refuse-cli", "exit 97");
  shim("signaled-cli", 'echo "agent received signal"; kill -TERM "$$"');
  shim("dash-cli", "printf 'if true; then\\n' > bad.sh");
});

after(() => rmSync(fixture, { recursive: true, force: true }));

const setup = (name: string, input: unknown = brief) => {
  const dir = join(fixture, name);
  const task = join(dir, "task");
  const out = join(dir, "out");
  const work = join(dir, "work");
  const home = join(dir, "home");
  const prompt = join(dir, "prompt.txt");
  mkdirSync(task, { recursive: true });
  if (input !== null) {
    writeFileSync(join(task, "brief.json"), JSON.stringify(input));
  }
  return {
    name,
    dir,
    out,
    work,
    home,
    prompt,
    env: {
      CLONE_URL: cloneUrl,
      GH_TOKEN: token,
      HOME: home,
      OUT_DIR: out,
      PATH: `${bin}:${process.env.PATH}`,
      PROMPT_DUMP: prompt,
      SKILLS_REF: "",
      TASK_DIR: task,
      WORK_DIR: work,
      WORKER_CMD: "fake-cli",
      WORKER_TIMEOUT: "20",
    },
    report: () => JSON.parse(readFileSync(join(out, "report.json"), "utf-8")),
    patch: () => readFileSync(join(out, "patch.diff"), "utf-8"),
    hasPatch: () => existsSync(join(out, "patch.diff")),
    authPath: join(home, ".local/share/opencode/auth.json"),
  };
};
type Fixture = ReturnType<typeof setup>;

const run = (input: Fixture, overrides: NodeJS.ProcessEnv = {}) => {
  const env = { ...input.env, ...overrides };
  const container = `worker-fixture-${process.pid}-${input.name}`;
  // Docker needs the same absolute paths as the file:// origin and shell fixtures.
  const containerEnv = {
    ...env,
    PATH: `${bin}:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin`,
  };
  const child = image
    ? spawn(
        "docker",
        [
          "run",
          "--rm",
          "--network",
          "none",
          "--name",
          container,
          "--mount",
          `type=bind,source=${fixture},target=${fixture}`,
          ...Object.entries(containerEnv).flatMap(([key, value]) =>
            value === undefined ? [] : ["-e", `${key}=${value}`]
          ),
          image,
        ],
        { stdio: ["ignore", "pipe", "pipe"] }
      )
    : spawn(process.execPath, [entrypoint], {
        env: { ...env, SKILLS_SYNC_BIN: skillsSync },
        stdio: ["ignore", "pipe", "pipe"],
      });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const closed = once(child, "close");
  const isRunning = () => child.exitCode === null && child.signalCode === null;
  const stop = (signal: "SIGTERM" | "SIGINT") => {
    if (image) {
      execFileSync("docker", ["kill", "--signal", signal, container]);
    } else {
      child.kill(signal);
    }
  };
  const readResult = async () => {
    const [code, signal] = await closed;
    const output = Buffer.concat(stdout).toString("utf-8");
    const log = output + Buffer.concat(stderr).toString("utf-8");
    return { code, log, output, signal };
  };
  return {
    stop,
    async result(expected: number) {
      const { code, log, output, signal } = await readResult();
      assert.equal(code, expected, `signal=${signal}\n${log}`);
      return { output, log };
    },
    async waitForAgent(ready: string) {
      for (
        let attempt = 0;
        attempt < 200 && isRunning() && !existsSync(ready);
        attempt += 1
      ) {
        await delay(50);
      }
      if (existsSync(ready)) {
        return;
      }
      if (isRunning()) {
        stop("SIGTERM");
      }
      const { log } = await readResult();
      assert.fail(`worker never reached the agent\n${log}`);
    },
  };
};

const assertMarkers = (fixtureRun: Fixture, output: string) => {
  const patch = output.match(
    /^---PATCH_B64_BEGIN---\n(?<patch>[^\n]+)\n---PATCH_B64_END---$/mu
  )?.groups?.patch;
  const report = output.match(
    /^---REPORT_B64_BEGIN---\n(?<report>[^\n]+)\n---REPORT_B64_END---$/mu
  )?.groups?.report;
  assert.ok(report, output);
  assert.deepEqual(
    JSON.parse(Buffer.from(report, "base64").toString()),
    fixtureRun.report()
  );
  if (fixtureRun.hasPatch()) {
    assert.ok(patch, output);
    assert.equal(Buffer.from(patch, "base64").toString(), fixtureRun.patch());
  } else {
    assert.equal(patch, undefined);
  }
};

test("worker clones, edits, verifies and emits a credential-free patch and report", async () => {
  const input = setup("happy");
  const { log, output } = await run(input).result(0);
  const base = git(origin, "rev-parse", "HEAD");
  assert.match(input.patch(), /patched by fixture/u);
  assert.doesNotMatch(input.patch(), new RegExp(token, "u"));
  assert.equal(
    git(
      join(input.work, "repo"),
      "config",
      "--local",
      "--get",
      "remote.origin.url"
    ),
    "https://github.com/example/fixture.git"
  );
  assert.match(log, /pinned/u);
  assert.ok(existsSync(join(input.home, ".claude/skills/p-stack/SKILL.md")));
  const prompt = readFileSync(input.prompt, "utf-8");
  assert.match(prompt, /UNTRUSTED DATA/u);
  assert.match(prompt, /^\[K1\] Fixture conventions — docs\/conventions.md/mu);
  assert.match(
    prompt,
    /Fixture convention: README edits append exactly one line/u
  );
  assert.deepEqual(input.report(), {
    success: true,
    tests: "passed",
    summary:
      "context-used: K99\ncontext-used: K1, unknown\nfixture agent: editing README.md",
    base_sha: base,
    profile: "fixture",
    run_id: "fixture-1",
    skills_sync: null,
    knowledge: { status: "ok", supplied: 1, used: ["K1"] },
  });
  assertMarkers(input, output);
});

test("invalid run input is rejected before cloning", async () => {
  const input = setup("bad", {
    run_id: "",
    repository: "bad",
    issue: { number: "one" },
  });
  const { log } = await run(input).result(78);
  assert.match(log, /schema validation/u);
  assert.equal(input.report().tests, "cannot-attempt");
  assert.ok(!existsSync(join(input.work, "repo")));
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} stops the agent, preserves partial artifacts and scrubs credentials`, async () => {
    const input = setup(signal.toLowerCase());
    const ready = join(input.dir, "ready");
    const stopped = join(input.dir, "stopped");
    const worker = run(input, {
      AGENT_READY: ready,
      AGENT_STOPPED: stopped,
      OPENCODE_AUTH_B64: auth,
      WORKER_CMD: "slow-cli",
    });
    await worker.waitForAgent(ready);
    assert.ok(existsSync(input.authPath));
    worker.stop(signal);
    const { output } = await worker.result(143);
    assert.ok(existsSync(stopped));
    assert.equal(input.report().tests, "interrupted");
    assert.match(input.patch(), /partial edit/u);
    assert.ok(!existsSync(input.authPath));
    assertMarkers(input, output);
  });
}

test("untracked agent state stays out of the patch", async () => {
  const input = setup("stray");
  const { log } = await run(input, { WORKER_CMD: "stray-cli" }).result(0);
  assert.match(input.patch(), /patched by fixture/u);
  assert.doesNotMatch(input.patch(), /opencode\.db|\.cursor\//u);
  assert.match(log, /^\[worker\] patch: \d+ bytes \(cap 524288\)/mu);
});

test("forced-in agent state and oversize patches are rejected without a patch", async () => {
  const committed = setup("committed");
  const { log } = await run(committed, {
    WORKER_CMD: "commit-state-cli",
  }).result(65);
  assert.match(log, /h2\/\.cache\/tool\/state\.bin/u);
  assert.equal(committed.report().tests, "rejected");
  assert.ok(!committed.hasPatch());

  const oversize = setup("oversize");
  const size = await run(oversize, { WORKER_PATCH_MAX_BYTES: "64" }).result(65);
  assert.match(size.log, /over the 64-byte cap/u);
  assert.ok(!oversize.hasPatch());
  assertMarkers(oversize, size.output);
});

test("HOME inside the clone is refused before work", async () => {
  const input = setup("home-in-repo");
  await run(input, { HOME: join(input.work, "repo/h") }).result(78);
  assert.equal(input.report().tests, "cannot-attempt");
  assert.ok(!existsSync(join(input.work, "repo")));
});

test("the prepared worker and its agent hold no GitHub credential", async () => {
  const input = setup("prepared");
  const preparedEnv = {
    ...input.env,
    HOME: join(input.dir, "init-home"),
    FACTORY_REPO: brief.repository,
  };
  execFileSync("sh", [prepare], { env: preparedEnv });
  assert.equal(
    git(
      join(input.work, "repo"),
      "config",
      "--local",
      "--get",
      "remote.origin.url"
    ),
    "https://github.com/example/fixture.git"
  );
  assert.equal(spawnSync("grep", ["-rq", token, input.work]).status, 1);
  const probe = join(input.dir, "environ.txt");
  await run(input, {
    ENVIRON_DUMP: probe,
    GH_TOKEN: undefined,
    WORKER_CMD: "environ-cli",
    CLONE_URL: undefined,
  }).result(0);
  assert.match(input.patch(), /patched by fixture/u);
  const environ = readFileSync(probe, "utf-8");
  assert.match(environ, /^entrypoint: clean\nagent: clean\n/u);
  if (image) {
    assert.match(environ, /^entrypoint pid: 1$/mu);
  }
  const refused = await run(input).result(78);
  assert.match(refused.log, /still holds a GitHub credential/u);
});

test("legacy fallback drops the token from the agent environment", async () => {
  const input = setup("legacy");
  const probe = join(input.dir, "environ.txt");
  await run(input, { ENVIRON_DUMP: probe, WORKER_CMD: "environ-cli" }).result(
    0
  );
  // The split is required because exec-time env remains readable through procfs.
  assert.match(
    readFileSync(probe, "utf-8"),
    /^entrypoint: token\nagent: clean\n/u
  );
});

test("model config is valid JSON, and missing model credentials refuse the run", async () => {
  const input = setup("model");
  await run(input, {
    OPENCODE_AUTH_B64: Buffer.from(auth).toString("base64"),
  }).result(0);
  const config = JSON.parse(
    readFileSync(join(input.home, ".config/opencode/opencode.jsonc"), "utf-8")
  );
  assert.equal(config.$schema, "https://opencode.ai/config.json");
  assert.equal(config.model, input.report().model);
  assert.ok(!existsSync(input.authPath));

  const noKey = setup("no-key");
  const { log } = await run(noKey, { WORKER_CMD: "opencode run" }).result(78);
  assert.match(log, /CANNOT ATTEMPT: no model credential/u);
  assert.equal(noKey.report().tests, "cannot-attempt");
});

test("failed required skills sync maps prepare's exit 78 to cannot-attempt", async () => {
  const input = setup("bad-skills");
  const { log } = await run(input, {
    SKILLS_REF: "0123456789abcdef0123456789abcdef01234567",
    SKILLS_REPO_URL: pathToFileURL(join(fixture, "no-such-skills-repo")).href,
    SKILLS_TARGET: join(input.dir, "target"),
    SKILLS_WORKDIR: join(input.dir, "sync"),
    SKILLS_STATUS_FILE: join(input.dir, "status.json"),
  }).result(78);
  assert.match(log, /\[prepare\] CANNOT ATTEMPT: private skills sync failed/u);
  assert.equal(input.report().tests, "cannot-attempt");
});

test("an agent exit 97 is recorded as a failed attempt, not a worker refusal", async () => {
  const input = setup("refuse");
  await run(input, { WORKER_CMD: "refuse-cli" }).result(1);
  assert.equal(input.report().summary, "agent CLI failed (exit 97)");
  assert.equal(input.report().tests, "not-run");
});

test("a signaled agent emits its log tail and a failed-attempt report", async () => {
  const input = setup("signaled-agent");
  const { log } = await run(input, { WORKER_CMD: "signaled-cli" }).result(1);
  assert.match(log, /agent received signal/u);
  assert.equal(input.report().summary, "agent CLI failed (exit 143)");
  assert.equal(input.report().tests, "not-run");
});

test("env brief works with default verification, including dash syntax failures", async () => {
  const noVerify = { ...brief, verify_command: "" };
  const input = setup("env-brief", null);
  await run(input, {
    FACTORY_BRIEF_B64: Buffer.from(JSON.stringify(noVerify)).toString("base64"),
  }).result(0);
  assert.equal(input.report().tests, "no-command-configured");
  const invalid = setup("bad-shell", noVerify);
  const { log } = await run(invalid, { WORKER_CMD: "dash-cli" }).result(1);
  assert.match(log, /verify \(dash -n\): bad\.sh/u);
  assert.equal(invalid.report().tests, "failed");
});
