// Port of apps/shared/tests/skills-sync.test.sh. The fixture repository, the
// assertions and the scenarios are the shell test's; the library under test is
// the Effect service. A token is supplied by the test so the port also proves
// it never reaches git argv or env, which the shell test could not observe.
import { execFileSync } from "node:child_process";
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

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandResult, CommandSpec } from "@homelab/process/command";
import type { ProcessError } from "@homelab/process/errors";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import { Effect, Layer, Schema } from "effect";
import { afterEach, assert } from "vitest";

import type { SkillsError } from "../src/errors.ts";
import { StatusRecord } from "../src/status.ts";
import { linkGenerated } from "../src/store.ts";
import type { SyncOutcome } from "../src/sync.ts";
import { runFromEnv } from "../src/sync.ts";

const roots: string[] = [];
afterEach(() => {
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
        'case "$*" in',
        "  *fetch*)",
        '    [ -n "$GIT_ASKPASS" ] || { echo "GIT_ASKPASS unset" >&2; exit 1; }',
        '    "$GIT_ASKPASS" "Password for \'https://github.com\': " >/dev/null 2>&1 || { echo "cannot exec GIT_ASKPASS" >&2; exit 128; }',
        "    ;;",
        "esac",
        'exec "$REAL_GIT" "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 }
    );
    chmodSync(script, 0o755);
    process.env.PATH = `${shim}:${original}`;
    yield* run(envFor(fixture)).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.env.PATH = original;
        })
      )
    );
    assert.equal(readStatus(fixture.status).ok, true);
  })
);
