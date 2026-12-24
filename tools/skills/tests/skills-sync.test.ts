import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandResult, CommandSpec } from "@homelab/process/command";
import type { ProcessError } from "@homelab/process/errors";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import { Effect, Layer, Schema } from "effect";
import { afterEach, assert, vi } from "vitest";
import { parse } from "yaml";

import type { SkillsError } from "../src/errors.ts";
import { StatusRecord } from "../src/status.ts";
import { linkGenerated } from "../src/store.ts";
import type { SyncOutcome } from "../src/sync.ts";
import { runFromEnv } from "../src/sync.ts";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const makeRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "skills-sync-"));
  roots.push(root);
  return root;
};

const git = (repo: string, args: readonly string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf-8" }).trim();

const commit = (repo: string, message: string): string => {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", message]);
  return git(repo, ["rev-parse", "HEAD"]);
};

const mkSkill = (repo: string, name: string, content: string): void => {
  const dir = path.join(repo, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), `${content}\n`);
};

const makeRepo = (root: string): string => {
  const repo = path.join(root, "fixture-repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "fixture@example.com"]);
  git(repo, ["config", "user.name", "fixture"]);
  git(repo, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  mkSkill(repo, "software-development/poteto-mode", "private-poteto");
  mkSkill(repo, "software-development/k3s-ops", "private-k3s");
  // A token-shaped secret, assembled from pieces so the source itself
  // matches no secret pattern — gitleaks scans the working tree, and a
  // literal fixture token would fail the very gate this suite tests.
  const fixtureToken = `ghp_${"A".repeat(36)}`;
  mkSkill(repo, "homelab/secret-skill", `token: ${fixtureToken}`);
  commit(repo, "fixture one");
  return repo;
};

interface Fixture {
  readonly clone: string;
  readonly links: string;
  readonly publicDir: string;
  readonly repo: string;
  readonly root: string;
  readonly status: string;
  readonly store: string;
}

const makeFixture = (): Fixture => {
  const root = makeRoot();
  return {
    clone: path.join(root, "workdir"),
    links: path.join(root, "harness-skills"),
    publicDir: path.join(root, "public"),
    repo: makeRepo(root),
    root,
    status: path.join(root, "status.json"),
    store: path.join(root, "store"),
  };
};

type Env = Readonly<Record<string, string | undefined>>;

const envFor = (fixture: Fixture, overrides: Env = {}): Env => ({
  GH_TOKEN: "fixture-dummy-token",
  SKILLS_ALLOWLIST:
    "software-development/poteto-mode\nsoftware-development/k3s-ops",
  SKILLS_REF: git(fixture.repo, ["rev-parse", "HEAD"]),
  SKILLS_REPO_URL: `file://${fixture.repo}`,
  SKILLS_STATUS_FILE: fixture.status,
  SKILLS_TARGET: fixture.store,
  SKILLS_WORKDIR: fixture.clone,
  ...overrides,
});

const bundle = fileURLToPath(new URL("../dist/main.mjs", import.meta.url));
const source = fileURLToPath(new URL("../src/main.ts", import.meta.url));

const runCli = (
  entrypoint: string,
  args: readonly string[],
  env: Env,
  cwd?: string
) =>
  spawnSync(process.execPath, [entrypoint, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, ...env },
    timeout: 5000,
  });

const cli = (args: readonly string[], env: Env, cwd?: string) =>
  runCli(bundle, args, env, cwd);

const CLI_TEST_TIMEOUT = 20_000;

const adapter = (args: readonly string[], env: Env) =>
  spawnSync("sh", args, {
    encoding: "utf-8",
    env: {
      ...process.env,
      ...env,
      SKILLS_SYNC_BIN: bundle,
      SKILLS_SYNC_NODE: process.execPath,
    },
    timeout: 5000,
  });

const adapterPath = fileURLToPath(
  new URL("../../../apps/shared/skills-lib.sh", import.meta.url)
);

const liveProcess = ProcessLive.pipe(Layer.provide(NodeServices.layer));

type Intercept = (
  spec: CommandSpec
) => Effect.Effect<CommandResult, ProcessError> | undefined;

const makeRuntime = (calls: CommandSpec[], intercept?: Intercept) => {
  const recording = Layer.effect(
    Process,
    Process.pipe(
      Effect.map((inner) =>
        Process.of({
          run: (spec) => {
            calls.push(spec);
            const answer = intercept?.(spec);
            return answer === undefined ? inner.run(spec) : answer;
          },
        })
      )
    )
  );
  return Layer.merge(
    recording.pipe(Layer.provide(liveProcess)),
    NodeServices.layer
  );
};

const run = (
  env: Env,
  calls: CommandSpec[] = [],
  intercept?: Intercept
): Effect.Effect<SyncOutcome, SkillsError> =>
  runFromEnv(env).pipe(Effect.provide(makeRuntime(calls, intercept)));

const fail = (env: Env, calls: CommandSpec[] = [], intercept?: Intercept) =>
  Effect.flip(run(env, calls, intercept));

const readStatus = (file: string) =>
  Schema.decodeUnknownSync(StatusRecord)(
    JSON.parse(readFileSync(file, "utf-8"))
  );

const walk = (root: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
};

const snapshot = (root: string): readonly string[] =>
  walk(root)
    .toSorted()
    .map(
      (file) =>
        `${path.relative(root, file)}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`
    );

const textUnder = (root: string): string =>
  walk(root)
    .filter((file) => !file.endsWith(".pack") && !file.endsWith(".idx"))
    .map((file) => readFileSync(file, "utf-8"))
    .join("\n");

const link = (store: string, links: string): Effect.Effect<void, SkillsError> =>
  Effect.asVoid(
    linkGenerated(store, links).pipe(Effect.provide(NodeServices.layer))
  );

const effect = it.live;

effect("pinned SHA sync installs the allowlist and records the commit", () =>
  Effect.gen(function* testBody1() {
    const fixture = makeFixture();
    const env = envFor(fixture);
    const calls: CommandSpec[] = [];
    const outcome = yield* run(env, calls);

    const status = readStatus(fixture.status);
    assert.equal(status.ok, true);
    assert.equal(status.ref, env.SKILLS_REF);
    assert.equal(status.commit, env.SKILLS_REF);
    assert.equal(outcome.skillCount, 2);
    assert.isTrue(
      existsSync(
        path.join(fixture.store, "software-development/poteto-mode/SKILL.md")
      )
    );
    assert.isTrue(
      existsSync(
        path.join(fixture.store, "software-development/k3s-ops/SKILL.md")
      )
    );
    assert.isFalse(existsSync(path.join(fixture.store, "homelab")));
    assert.isTrue(
      existsSync(path.join(fixture.store, ".skills-sync-generated"))
    );

    for (const call of calls) {
      assert.notInclude(call.args.join(" "), "fixture-dummy-token");
      for (const value of Object.values(call.env ?? {})) {
        assert.notInclude(value, "fixture-dummy-token");
      }
    }
    const config = execFileSync(
      "git",
      ["-C", fixture.clone, "config", "--list"],
      { encoding: "utf-8" }
    );
    assert.notInclude(config, "fixture-dummy-token");
    assert.notInclude(
      textUnder(path.join(fixture.clone, ".git")),
      "fixture-dummy-token"
    );
  })
);

effect("a repeat sync is byte-identical", () =>
  Effect.gen(function* testBody2() {
    const fixture = makeFixture();
    const env = envFor(fixture);
    yield* run(env);
    const before = snapshot(fixture.store);
    yield* run(env);
    assert.deepEqual(snapshot(fixture.store), before);
    assert.equal(readStatus(fixture.status).ok, true);
  })
);

effect("a later sync removes an obsolete generated skill", () =>
  Effect.gen(function* testBody3() {
    const fixture = makeFixture();
    yield* run(envFor(fixture));

    git(fixture.repo, ["rm", "-rq", "skills/software-development/k3s-ops"]);
    mkSkill(fixture.repo, "software-development/new-skill", "private-new");
    const sha = commit(fixture.repo, "fixture two");
    yield* run(
      envFor(fixture, {
        SKILLS_ALLOWLIST:
          "software-development/poteto-mode\nsoftware-development/new-skill",
        SKILLS_REF: sha,
      })
    );

    assert.equal(readStatus(fixture.status).commit, sha);
    assert.isTrue(
      existsSync(
        path.join(fixture.store, "software-development/new-skill/SKILL.md")
      )
    );
    assert.isFalse(
      existsSync(path.join(fixture.store, "software-development/k3s-ops"))
    );
  })
);

effect("private skills deterministically shadow public ones", () =>
  Effect.gen(function* testBody4() {
    const fixture = makeFixture();
    mkdirSync(
      path.join(fixture.publicDir, "software-development/poteto-mode"),
      { recursive: true }
    );
    mkdirSync(
      path.join(fixture.publicDir, "software-development/only-public"),
      { recursive: true }
    );
    writeFileSync(
      path.join(fixture.publicDir, "software-development/poteto-mode/SKILL.md"),
      "public-poteto\n"
    );
    writeFileSync(
      path.join(fixture.publicDir, "software-development/only-public/SKILL.md"),
      "public-only\n"
    );

    yield* run(envFor(fixture, { SKILLS_PUBLIC_DIR: fixture.publicDir }));

    assert.include(
      readFileSync(
        path.join(fixture.store, "software-development/poteto-mode/SKILL.md"),
        "utf-8"
      ),
      "private-poteto"
    );
    assert.include(
      readFileSync(
        path.join(fixture.store, "software-development/only-public/SKILL.md"),
        "utf-8"
      ),
      "public-only"
    );
  })
);

effect("the link farm owns only its own links and removes stale ones", () =>
  Effect.gen(function* testBody5() {
    const fixture = makeFixture();
    yield* run(envFor(fixture));

    yield* link(fixture.store, fixture.links);
    assert.equal(
      readlinkSync(
        path.join(fixture.links, "software-development/poteto-mode")
      ),
      path.join(fixture.store, "software-development/poteto-mode")
    );

    symlinkSync(
      path.join(fixture.store, "software-development/removed-skill"),
      path.join(fixture.links, "software-development/removed-skill")
    );
    rmSync(path.join(fixture.links, "software-development/poteto-mode"));
    writeFileSync(
      path.join(fixture.links, "software-development/poteto-mode"),
      "user data\n"
    );
    yield* link(fixture.store, fixture.links);

    assert.isFalse(
      existsSync(path.join(fixture.links, "software-development/removed-skill"))
    );
    assert.isTrue(
      lstatSync(
        path.join(fixture.links, "software-development/k3s-ops")
      ).isSymbolicLink()
    );
    assert.equal(
      readFileSync(
        path.join(fixture.links, "software-development/poteto-mode"),
        "utf-8"
      ),
      "user data\n"
    );
    assert.isFalse(
      lstatSync(
        path.join(fixture.links, "software-development/poteto-mode")
      ).isSymbolicLink()
    );
  })
);

effect("an unknown pinned SHA fails clearly and keeps the previous store", () =>
  Effect.gen(function* testBody6() {
    const fixture = makeFixture();
    yield* run(envFor(fixture));
    const error = yield* fail(
      envFor(fixture, {
        SKILLS_REF: "0000000000000000000000000000000000000000",
      })
    );

    assert.include(error.message, "fetch");
    const status = readStatus(fixture.status);
    assert.equal(status.ok, false);
    assert.include(String(status.error), "fetch");
    assert.include(
      readFileSync(
        path.join(fixture.store, "software-development/poteto-mode/SKILL.md"),
        "utf-8"
      ),
      "private-poteto"
    );
  })
);

effect("pinned-commit verification catches a resolving mismatch", () =>
  Effect.gen(function* testBody7() {
    const fixture = makeFixture();
    const env = envFor(fixture);
    const fake: CommandResult = {
      command: "git",
      exitCode: 0,
      stderr: "",
      stdout: "1111111111111111111111111111111111111111\n",
    };
    const error = yield* fail(env, [], (spec) =>
      spec.args.includes("rev-parse") && spec.args.includes("HEAD")
        ? Effect.succeed(fake)
        : undefined
    );

    assert.include(error.message, "mismatch");
    assert.include(String(readStatus(fixture.status).error), "mismatch");
  })
);

effect("secret-looking skill content is refused and the store survives", () =>
  Effect.gen(function* testBody8() {
    const fixture = makeFixture();
    yield* run(envFor(fixture));
    const error = yield* fail(
      envFor(fixture, { SKILLS_ALLOWLIST: "homelab/secret-skill" })
    );

    assert.include(error.message, "secret-looking");
    const status = readStatus(fixture.status);
    assert.equal(status.ok, false);
    assert.include(String(status.error), "secret-looking");
    assert.include(
      readFileSync(
        path.join(fixture.store, "software-development/poteto-mode/SKILL.md"),
        "utf-8"
      ),
      "private-poteto"
    );
  })
);

effect("docs that merely name token shapes still install", () =>
  Effect.gen(function* testBody9() {
    const fixture = makeFixture();
    const m1 = ["github", "_pat_"].join("");
    const m2 = ["tskey-auth", "-"].join("");
    mkSkill(
      fixture.repo,
      "homelab/doc-skill",
      `docs mention ${m1}11ASQ3L rotation, ${m2}rotation, and ghp_ notes`
    );
    const sha = commit(fixture.repo, "fixture docs");

    yield* run(
      envFor(fixture, {
        SKILLS_ALLOWLIST: "homelab/doc-skill",
        SKILLS_REF: sha,
      })
    );

    assert.equal(readStatus(fixture.status).ok, true);
    assert.isTrue(
      existsSync(path.join(fixture.store, "homelab/doc-skill/SKILL.md"))
    );
  })
);

effect("a branch ref resolves and records the commit", () =>
  Effect.gen(function* testBody10() {
    const fixture = makeFixture();
    yield* run(envFor(fixture, { SKILLS_REF: "main" }));

    assert.equal(readStatus(fixture.status).ok, true);
    assert.equal(
      readStatus(fixture.status).commit,
      git(fixture.repo, ["rev-parse", "main"])
    );
  })
);

effect("the askpass helper is executable by the git child", () =>
  Effect.gen(function* testBody11() {
    const fixture = makeFixture();
    const repoUrl = "https://example.invalid/fixture";
    const env = envFor(fixture, { SKILLS_REPO_URL: repoUrl });
    const token = "fixture-dummy-token";
    const tokenKeys = [
      "GH_ENTERPRISE_TOKEN",
      "GH_TOKEN",
      "GITHUB_ENTERPRISE_TOKEN",
      "GITHUB_TOKEN",
      "GITHUB_TOKEN_FILE",
      "SKILLS_AUTH_TOKEN",
      "SKILLS_TOKEN_SESSION",
    ];
    const original = process.env.PATH;
    const shim = path.join(fixture.root, "bin");
    mkdirSync(shim);
    const realGit = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf-8",
    }).trim();
    const script = path.join(shim, "git");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        `REAL_GIT=${realGit}`,
        `[ -z "${tokenKeys.map((key) => `\${${key}:-}`).join("")}" ] || { echo "inherited a credential" >&2; exit 1; }`,
        'case "$*" in',
        "  *fetch*)",
        '    [ -n "$GIT_ASKPASS" ] || { echo "GIT_ASKPASS unset" >&2; exit 1; }',
        '    "$GIT_ASKPASS" "Password for \'https://github.com\': " >/dev/null 2>&1 || { echo "cannot exec GIT_ASKPASS" >&2; exit 128; }',
        `    [ "$("$GIT_ASKPASS" "Password")" = "${token}" ] || exit 1`,
        `    exec "$REAL_GIT" -c "url.file://${fixture.repo}.insteadOf=${repoUrl}" "$@"`,
        "    ;;",
        "esac",
        'exec "$REAL_GIT" "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 }
    );
    chmodSync(script, 0o755);
    for (const key of tokenKeys) {
      vi.stubEnv(key, token);
    }
    process.env.PATH = `${shim}:${original}`;
    const calls: CommandSpec[] = [];
    yield* run(env, calls).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.env.PATH = original;
        })
      )
    );
    assert.equal(readStatus(fixture.status).ok, true);
    assert.deepEqual(
      calls.map(({ args }) => (args[0] === "-C" ? args[2] : args[0])),
      ["init", "remote", "fetch", "checkout", "rev-parse"]
    );
    for (const call of calls) {
      assert.notInclude(call.args.join(" "), token);
      for (const key of tokenKeys) {
        assert.equal(call.env?.[key], "");
      }
    }
  })
);

it(
  "syncs by default or explicitly and keeps a healthy status after a link failure",
  () => {
    const fixture = makeFixture();
    const env = envFor(fixture, { SKILLS_ALLOWLIST: "" });
    const defaultSync = cli([], env);
    assert.equal(defaultSync.status, 0, defaultSync.stderr);
    assert.equal(readStatus(fixture.status).skills, 0);

    const blocked = path.join(fixture.root, "blocked");
    writeFileSync(blocked, "not a directory");
    const sync = cli(
      ["sync"],
      envFor(fixture, {
        SKILLS_LINK_DIRS: `${blocked}:${fixture.links}`,
      })
    );
    assert.equal(sync.status, 0, sync.stderr);
    assert.include(sync.stderr, "skills-sync WARNING: cannot create");
    assert.include(sync.stdout, "skills-sync OK:");
    assert.equal(readStatus(fixture.status).ok, true);
    assert.isTrue(
      existsSync(
        path.join(fixture.links, "software-development/poteto-mode/SKILL.md")
      )
    );
  },
  CLI_TEST_TIMEOUT
);

it(
  "attaches positional or named paths without fetching",
  () => {
    const root = makeRoot();
    mkSkill(root, "example", "fixture skill");
    const env = { SKILLS_REF: undefined, SKILLS_TARGET: undefined };
    for (const args of [
      ["skills", "positional"],
      ["--target", "named", "--store", "skills"],
    ]) {
      const result = cli(["attach", ...args], env, root);
      assert.equal(result.status, 0, result.stderr);
      const target = args[0] === "--target" ? "named" : "positional";
      assert.equal(
        readlinkSync(path.join(root, target, "example")),
        path.join(root, "skills", "example")
      );
    }
    assert.equal(cli(["attach", "--store", "skills"], env).status, 1);
    const missing = cli(["attach", "missing", "target"], env, root);
    assert.equal(missing.status, 1);
    assert.include(missing.stderr, "link source store");
  },
  CLI_TEST_TIMEOUT
);

it(
  "prints the explicit, configured, or default status and rejects invalid files",
  () => {
    const fixture = makeFixture();
    const env = envFor(fixture, { SKILLS_STATUS_FILE: "" });
    const sync = cli(["sync"], env);
    assert.equal(sync.status, 0, sync.stderr);
    const file = path.join(fixture.root, "skills-sync/status.json");
    const expected = readFileSync(file, "utf-8");
    for (const result of [
      cli(["status", file], { SKILLS_STATUS_FILE: "ignored" }),
      cli(["status"], { SKILLS_STATUS_FILE: file, SKILLS_TARGET: undefined }),
      cli(["status"], env),
    ]) {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
    assert.equal(cli(["status", fixture.status], env).status, 1);
    writeFileSync(fixture.status, "{");
    const invalid = cli(["status", fixture.status], env);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, "");
    assert.include(invalid.stderr, "invalid status");
  },
  CLI_TEST_TIMEOUT
);

it("rejects embedded HTTP credentials without printing them", () => {
  const fixture = makeFixture();
  const result = runCli(
    source,
    ["sync"],
    envFor(fixture, {
      SKILLS_REPO_URL: "https://user:fixture-dummy-token@example.invalid/repo",
    })
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.include(result.stderr, "must not contain HTTP credentials");
  assert.notInclude(result.stderr, "fixture-dummy-token");
  assert.isFalse(existsSync(fixture.clone));
});

it(
  "runs the shell init driver against the bundle and links configured targets",
  () => {
    const fixture = makeFixture();
    const env = envFor(fixture, { SKILLS_LINK_DIRS: fixture.links });
    const result = adapter([adapterPath], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readStatus(fixture.status).ok, true);
    assert.isTrue(
      existsSync(
        path.join(fixture.links, "software-development/poteto-mode/SKILL.md")
      )
    );
    const failure = adapter([adapterPath], {
      ...env,
      SKILLS_REPO_URL: `file://${fixture.root}/missing`,
    });
    assert.equal(failure.status, 1);
    assert.equal(readStatus(fixture.status).ok, false);
    assert.include(failure.stderr, "fetch");
    assert.isTrue(
      existsSync(
        path.join(fixture.links, "software-development/poteto-mode/SKILL.md")
      )
    );
  },
  CLI_TEST_TIMEOUT
);

it(
  "sources the adapter to sync without linking, then attaches without fetching",
  () => {
    const fixture = makeFixture();
    const env = envFor(fixture, { SKILLS_LINK_DIRS: fixture.links });
    const result = adapter(
      [
        "-eu",
        "-c",
        '. "$1"; skills_sync; test ! -e "$SKILLS_LINK_DIRS"; rm -rf "$SKILLS_WORKDIR"; SKILLS_REPO_URL=file:///nonexistent skills_link_generated "$SKILLS_TARGET" "$SKILLS_LINK_DIRS"',
        "fixture",
        adapterPath,
      ],
      env
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readStatus(fixture.status).ok, true);
    assert.isFalse(existsSync(fixture.clone));
    assert.isTrue(
      existsSync(
        path.join(fixture.links, "software-development/poteto-mode/SKILL.md")
      )
    );
  },
  CLI_TEST_TIMEOUT
);

const InitContainers = Schema.Struct({
  spec: Schema.Struct({
    template: Schema.Struct({
      spec: Schema.Struct({
        initContainers: Schema.Array(
          Schema.Struct({
            command: Schema.Array(Schema.String),
            name: Schema.String,
          })
        ),
      }),
    }),
  }),
});

it.each(["hermes", "t3code"])(
  "%s init container syncs with node and never blocks the pod",
  (app) => {
    const manifest = Schema.decodeUnknownSync(InitContainers)(
      parse(
        readFileSync(
          new URL(
            `../../../deploy/${app}/base/statefulset.yaml`,
            import.meta.url
          ),
          "utf-8"
        )
      )
    );
    const [shell = "", flag = "", script = ""] =
      manifest.spec.template.spec.initContainers.find(
        ({ name }) => name === "skills-sync"
      )?.command ?? [];
    const installed = "node /usr/local/lib/skills-sync/main.mjs sync";
    assert.include(script, installed);

    const fixture = makeFixture();
    const boot = (overrides: Env = {}) =>
      spawnSync(
        shell,
        [flag, script.replace(installed, `node "${bundle}" sync`)],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            ...envFor(fixture, overrides),
            PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
          },
          timeout: 5000,
        }
      );
    const ok = boot();
    assert.equal(ok.status, 0, ok.stderr);
    assert.include(ok.stdout, "[skills-sync] OK");
    const degraded = boot({
      SKILLS_REPO_URL: `file://${fixture.root}/missing`,
    });
    assert.equal(degraded.status, 0, degraded.stderr);
    assert.include(degraded.stderr, "[skills-sync] FAILED (degraded)");
    assert.equal(readStatus(fixture.status).ok, false);
  },
  CLI_TEST_TIMEOUT
);
