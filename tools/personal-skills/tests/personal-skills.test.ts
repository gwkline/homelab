// Port of scripts/check-personal-skills.sh. The fixture repository, the
// scenarios and the assertions are the shell check's; the code under test is
// the Effect service. Extra cases characterise the old installer's adapters
// and degradation contract that the shell check did not observe.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { Console as NodeConsole } from "node:console";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Layer, Schema } from "effect";
import { afterEach, assert, vi } from "vitest";

import { posixChecksum } from "../src/checksum.ts";
import { runCli } from "../src/cli.ts";
import type { PersonalSkillsError } from "../src/errors.ts";
import { frontmatterField, stripFrontmatter } from "../src/frontmatter.ts";
import type { InstallOutcome } from "../src/install.ts";
import { runFromEnv } from "../src/install.ts";
import type { ManifestEntry } from "../src/manifest.ts";
import { manifestEntries, renderManifest } from "../src/manifest.ts";
import { StatusRecord } from "../src/status.ts";

const fixture = path.join(
  import.meta.dirname,
  "../../../examples/personal-skills-fixture"
);
const SAMPLE = "tailnet-etiquette";

it("matches POSIX cksum for empty, ASCII and multi-byte-length inputs", () => {
  assert.equal(posixChecksum(new Uint8Array()), "4294967295:0");
  assert.equal(
    posixChecksum(new TextEncoder().encode("123456789")),
    "930766865:9"
  );
  assert.equal(posixChecksum(new Uint8Array(256)), "4215202376:256");
});

it("strips fenced frontmatter without reading nested or body fields", () => {
  const text =
    "---\r\n description: nested\r\ndescription:\tfirst\r\n---\r\nbody";
  assert.equal(frontmatterField(text, "description"), "first\r");
  assert.equal(stripFrontmatter(text), "body\n");
  assert.equal(
    frontmatterField("---\n---\ndescription: body", "description"),
    ""
  );
  assert.equal(frontmatterField("description: body", "description"), "");
  assert.equal(stripFrontmatter(""), "");
  assert.equal(stripFrontmatter("body"), "body");
  assert.equal(stripFrontmatter("---\ndescription: unclosed"), "");
  assert.equal(
    frontmatterField("---\ndescription: unclosed", "description"),
    "unclosed"
  );
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const makeRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "personal-skills-"));
  roots.push(root);
  return root;
};

interface Sandbox {
  readonly hermes: string;
  readonly home: string;
  readonly root: string;
}

const makeSandbox = (): Sandbox => {
  const root = makeRoot();
  return {
    hermes: path.join(root, "hermes"),
    home: path.join(root, "home"),
    root,
  };
};

type Env = Readonly<Record<string, string | undefined>>;

const entrypoint = path.join(import.meta.dirname, "../src/main.ts");

const cli = (args: readonly string[], env: Env = {}) =>
  spawnSync(process.execPath, [entrypoint, ...args], {
    encoding: "utf-8",
    env,
  });

const envFor = (sandbox: Sandbox, overrides: Env = {}): Env => ({
  HERMES_HOME: sandbox.hermes,
  HOME: sandbox.home,
  SKILLS_SOURCE: fixture,
  ...overrides,
});

const runtime = Layer.merge(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer
);

const captureOutput = () => {
  let output = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      output += chunk.toString("utf-8");
      done();
    },
  });
  return { stream, text: () => output };
};

const invoke = Effect.fnUntraced(function* invoke(
  args: readonly string[],
  env: Env = {}
) {
  const stdout = captureOutput();
  const stderr = captureOutput();
  const status = yield* runCli(entrypoint, args, env).pipe(
    Effect.provide(runtime),
    Effect.provideService(
      Console.Console,
      new NodeConsole({ stderr: stderr.stream, stdout: stdout.stream })
    )
  );
  return { status, stderr: stderr.text(), stdout: stdout.text() };
});

const run = (env: Env): Effect.Effect<InstallOutcome, PersonalSkillsError> =>
  runFromEnv(env).pipe(Effect.provide(runtime));

const entries = (
  dir: string
): Effect.Effect<readonly ManifestEntry[], PersonalSkillsError> =>
  manifestEntries(dir).pipe(Effect.provide(NodeServices.layer));

const readStatusText = (sandbox: Sandbox) =>
  readFileSync(path.join(sandbox.home, ".agent-skills/status.json"), "utf-8");

const readStatus = (sandbox: Sandbox) =>
  Schema.decodeUnknownSync(StatusRecord)(JSON.parse(readStatusText(sandbox)));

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
        `${path.relative(root, file)}:${readFileSync(file).toString("hex")}`
    );

const receiptField = (file: string, key: string): string => {
  const line = readFileSync(file, "utf-8")
    .split("\n")
    .find((candidate) => candidate.startsWith(`${key}=`));
  assert.isDefined(line);
  return String(line).slice(key.length + 1);
};

const occurrences = (haystack: string, needle: string): number =>
  haystack.split(needle).length - 1;

const copyFixture = (root: string): string => {
  const dest = path.join(root, "source");
  for (const file of walk(fixture)) {
    const target = path.join(dest, path.relative(fixture, file));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(file));
  }
  return dest;
};

const git = (repo: string, args: readonly string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf-8" }).trim();

const makeGitRepo = (): { readonly repo: string; readonly sha: string } => {
  const repo = path.join(makeRoot(), "repo");
  mkdirSync(path.join(repo, `skills/${SAMPLE}`), { recursive: true });
  writeFileSync(
    path.join(repo, "skills.yaml"),
    readFileSync(path.join(fixture, "skills.yaml"))
  );
  writeFileSync(
    path.join(repo, `skills/${SAMPLE}/SKILL.md`),
    readFileSync(path.join(fixture, `skills/${SAMPLE}/SKILL.md`))
  );
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "fixture@example.com"]);
  git(repo, ["config", "user.name", "fixture"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "fixture"]);
  return { repo, sha: git(repo, ["rev-parse", "HEAD"]) };
};

const effect = it.live;

it("the CLI prints the fixture manifest", () => {
  const manifest = cli(["manifest", fixture, "ignored"]);
  assert.equal(manifest.status, 0, manifest.stderr);
  assert.equal(manifest.stdout, `${SAMPLE} allow \n`);
  assert.equal(manifest.stderr, "");
}, 15_000);

effect.each([
  { args: () => ["manifest"], invocation: "missing manifest argument" },
  { args: () => ["manifest", makeRoot()], invocation: "missing manifest file" },
  { args: () => ["--help"], invocation: "unsupported help flag" },
  { args: () => ["--"], invocation: "bare option delimiter", smoke: true },
])("the CLI rejects: $invocation", ({ args, smoke }) =>
  Effect.gen(function* rejectInvocation() {
    const invalid = smoke ? cli(args()) : yield* invoke(args());
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /^usage: /u);
    assert.equal(invalid.stdout, "");
  })
);

effect.each([
  { code: 130, signal: "SIGINT" },
  { code: 143, signal: "SIGTERM" },
] as const)(
  "$signal interrupts the installer and removes its work directory",
  ({ code, signal }) =>
    Effect.gen(function* testSignalCleanup() {
      const sandbox = makeSandbox();
      const work = path.join(sandbox.root, "tmp");
      const ready = path.join(sandbox.root, "git-ready");
      mkdirSync(work);
      writeFileSync(
        path.join(sandbox.root, "git"),
        '#!/bin/sh\n: > "$READY"\nexec sleep 5\n',
        { mode: 0o700 }
      );
      const child = spawn(process.execPath, [entrypoint], {
        env: envFor(sandbox, {
          PATH: [sandbox.root, process.env.PATH ?? ""].join(path.delimiter),
          READY: ready,
          SKILLS_REF: "v1",
          SKILLS_SOURCE: "file:///unused",
          TMPDIR: work,
        }),
        stdio: "ignore",
      });
      const exited = once(child, "exit");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => child.kill()).pipe(
          Effect.andThen(Effect.promise(() => exited))
        )
      );
      yield* Effect.promise(() =>
        vi.waitFor(() => assert.isTrue(existsSync(ready)), { timeout: 15_000 })
      );
      assert.lengthOf(readdirSync(work), 1);
      assert.isTrue(child.kill(signal));
      assert.deepEqual(yield* Effect.promise(() => exited), [code, null]);
      assert.deepEqual(readdirSync(work), []);
    }),
  20_000
);

effect("the fixture manifest matches its directories", () =>
  Effect.gen(function* testManifest1() {
    const manifest = yield* entries(fixture);
    assert.isAbove(manifest.length, 0);

    const names = new Set(manifest.map((entry) => entry.name));
    for (const entry of manifest) {
      assert.match(entry.name, /^[a-z][a-z0-9-]{0,63}$/u);
      assert.include(["allow", "deny"], entry.allow);
      const dir = path.join(fixture, "skills", entry.name);
      assert.isTrue(existsSync(path.join(dir, "SKILL.md")));
      assert.match(
        readFileSync(path.join(dir, "SKILL.md"), "utf-8"),
        new RegExp(`^name:\\s*${entry.name}\\s*$`, "mu")
      );
      for (const file of entry.files) {
        assert.isTrue(existsSync(path.join(dir, file)));
      }
    }

    for (const entry of readdirSync(path.join(fixture, "skills"), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) {
        assert.isTrue(
          names.has(entry.name),
          `skills/${entry.name} is not registered in the manifest`
        );
      }
    }

    const sample = manifest.find((entry) => entry.name === SAMPLE);
    assert.isDefined(sample);
    assert.equal(sample?.allow, "allow");
  })
);

effect("renderManifest keeps the shell installer's line format", () =>
  Effect.gen(function* testManifest2() {
    const root = makeRoot();
    const source = path.join(root, "source");
    mkdirSync(path.join(source, "skills/alpha"), { recursive: true });
    mkdirSync(path.join(source, "skills/beta"), { recursive: true });
    writeFileSync(
      path.join(source, "skills.yaml"),
      [
        "skills:",
        "  - name: alpha",
        "    allow: true",
        "    files:",
        "      - run.sh",
        "  - name: beta",
        "",
      ].join("\n")
    );
    const manifest = yield* entries(source);
    assert.equal(renderManifest(manifest), "alpha allow run.sh\nbeta deny ");

    assert.deepEqual(
      manifest.find((entry) => entry.name === "beta")?.files,
      []
    );
  })
);

effect("the sample skill installs into claude + hermes + codex", () =>
  Effect.gen(function* testInstall1() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude hermes codex",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isTrue(outcome.ok);
    assert.isTrue(
      existsSync(path.join(sandbox.home, `.claude/skills/${SAMPLE}/SKILL.md`))
    );
    assert.isTrue(
      existsSync(path.join(sandbox.hermes, `skills/${SAMPLE}/SKILL.md`))
    );
    assert.include(
      readFileSync(path.join(sandbox.home, ".codex/AGENTS.md"), "utf-8"),
      `agent-skills:${SAMPLE}:begin`
    );
    assert.isTrue(
      existsSync(
        path.join(sandbox.home, `.agent-skills/receipts/claude/${SAMPLE}`)
      )
    );
    assert.isTrue(
      existsSync(
        path.join(sandbox.home, `.agent-skills/receipts/hermes/${SAMPLE}`)
      )
    );
    const status = readStatus(sandbox);
    assert.isTrue(status.ok);
    assert.equal(status.mode, "local");
    assert.equal(status.ref, "local");
    assert.equal(status.commit, "unknown");
    assert.equal(status.adapters, "claude hermes codex");
    assert.deepEqual(status.installed, [
      `claude/${SAMPLE}`,
      `hermes/${SAMPLE}`,
      `codex/${SAMPLE}`,
    ]);
    assert.deepEqual(status.skipped, []);
    assert.deepEqual(status.rejected, []);
    assert.deepEqual(status.errors, []);
  })
);

effect("a repeat install is a byte-identical no-op", () =>
  Effect.gen(function* testInstall2() {
    const sandbox = makeSandbox();
    const env = envFor(sandbox, {
      SKILLS_ADAPTERS: "claude hermes codex",
      SKILLS_ALLOWLIST: SAMPLE,
      SKILLS_STRICT: "1",
    });
    yield* run(env);
    const before = [
      ...snapshot(path.join(sandbox.home, ".claude/skills")),
      ...snapshot(path.join(sandbox.hermes, "skills")),
    ];
    const markerBefore = occurrences(
      readFileSync(path.join(sandbox.home, ".codex/AGENTS.md"), "utf-8"),
      `agent-skills:${SAMPLE}:begin`
    );
    yield* run(env);
    const after = [
      ...snapshot(path.join(sandbox.home, ".claude/skills")),
      ...snapshot(path.join(sandbox.hermes, "skills")),
    ];
    const markerAfter = occurrences(
      readFileSync(path.join(sandbox.home, ".codex/AGENTS.md"), "utf-8"),
      `agent-skills:${SAMPLE}:begin`
    );

    assert.deepEqual(after, before);
    assert.equal(markerAfter, markerBefore);
    assert.isTrue(readStatus(sandbox).ok);
  })
);

effect("an empty allowlist is default-deny", () =>
  Effect.gen(function* testInstall3() {
    const sandbox = makeSandbox();
    const outcome = yield* run(envFor(sandbox, { SKILLS_STRICT: "1" }));

    assert.isTrue(outcome.ok);
    assert.isFalse(existsSync(path.join(sandbox.home, ".claude/skills")));
  })
);

effect("an unknown allowlist entry is rejected", () =>
  Effect.gen(function* testInstall4() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ALLOWLIST: "not-a-real-skill",
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) =>
        error.includes("is not in the source manifest")
      )
    );
    assert.isFalse(existsSync(path.join(sandbox.home, ".claude/skills")));
  })
);

effect("pre-existing user content is never overwritten", () =>
  Effect.gen(function* testInstall5() {
    const sandbox = makeSandbox();
    const user = path.join(sandbox.home, `.claude/skills/${SAMPLE}/SKILL.md`);
    mkdirSync(path.dirname(user), { recursive: true });
    writeFileSync(user, "my own notes — do not touch\n");

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isTrue(outcome.ok);
    assert.include(readFileSync(user, "utf-8"), "my own notes — do not touch");
    assert.deepEqual(outcome.skipped, [`claude/${SAMPLE} (unowned target)`]);
  })
);

effect(
  "a path-valued legacy receipt does not authorize a directory overwrite",
  () =>
    Effect.gen(function* testLegacyReceipt() {
      const sandbox = makeSandbox();
      const target = path.join(sandbox.home, ".claude/skills", SAMPLE);
      mkdirSync(target, { recursive: true });
      writeFileSync(path.join(target, "SKILL.md"), "locally edited skill\n");
      writeFileSync(path.join(target, "user-note"), "extra user content\n");
      const before = snapshot(target);
      const receipt = path.join(
        sandbox.home,
        ".agent-skills/receipts/claude",
        SAMPLE
      );
      mkdirSync(path.dirname(receipt), { recursive: true });
      const legacy = `adapter=claude\nname=${SAMPLE}\nref=local\ncommit=unknown\nsum=${fixture}/skills/${SAMPLE}/SKILL.md\ntime=2026-01-01T00:00:00Z\n`;
      writeFileSync(receipt, legacy);

      const outcome = yield* run(
        envFor(sandbox, {
          SKILLS_ADAPTERS: "claude",
          SKILLS_ALLOWLIST: SAMPLE,
          SKILLS_STRICT: "1",
        })
      );

      assert.isTrue(outcome.ok);
      assert.deepEqual(outcome.skipped, [`claude/${SAMPLE} (legacy receipt)`]);
      assert.deepEqual(snapshot(target), before);
      assert.equal(readFileSync(receipt, "utf-8"), legacy);
    })
);

effect("an unreviewed file blocks the whole skill", () =>
  Effect.gen(function* testInstall6() {
    const sandbox = makeSandbox();
    const source = copyFixture(makeRoot());
    writeFileSync(
      path.join(source, `skills/${SAMPLE}/helper.sh`),
      "#!/bin/sh\ntrue\n"
    );

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_SOURCE: source,
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) =>
        error.includes("unreviewed file 'helper.sh'")
      )
    );
    assert.isFalse(
      existsSync(path.join(sandbox.home, `.claude/skills/${SAMPLE}/helper.sh`))
    );
    assert.deepEqual(outcome.rejected, [`${SAMPLE} (failed review gates)`]);
  })
);

effect("all five adapters render their own format", () =>
  Effect.gen(function* testAdapters1() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude opencode hermes cursor codex",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );
    assert.isTrue(outcome.ok);

    assert.isTrue(
      existsSync(
        path.join(sandbox.home, `.config/opencode/skill/${SAMPLE}/SKILL.md`)
      )
    );

    const mdc = readFileSync(
      path.join(sandbox.home, `.cursor/rules/agent-skills-${SAMPLE}.mdc`),
      "utf-8"
    );
    assert.match(
      mdc,
      /^---\ndescription: Naming and phrasing etiquette for homelab tailnet services in docs, commits, and chat\.\nalwaysApply: true\n---\n\n/u
    );
    assert.include(mdc, "# Tailnet etiquette");
    assert.notInclude(mdc, "name:");

    const codex = readFileSync(
      path.join(sandbox.home, ".codex/AGENTS.md"),
      "utf-8"
    );
    assert.include(codex, `<!-- agent-skills:${SAMPLE}:begin -->`);
    assert.include(codex, `## Skill: ${SAMPLE}`);
    assert.include(codex, `<!-- agent-skills:${SAMPLE}:end -->`);

    const skillMd = readFileSync(
      path.join(fixture, `skills/${SAMPLE}/SKILL.md`)
    );
    const sum = posixChecksum(skillMd);
    for (const adapter of ["claude", "opencode", "hermes", "cursor", "codex"]) {
      assert.equal(
        receiptField(
          path.join(
            sandbox.home,
            `.agent-skills/receipts/${adapter}/${SAMPLE}`
          ),
          "sum"
        ),
        sum
      );
    }
  })
);

effect("a secret-looking skill is refused", () =>
  Effect.gen(function* testAdapters2() {
    const sandbox = makeSandbox();
    const source = copyFixture(makeRoot());
    const token = ["ghp_", "A".repeat(36)].join("");
    writeFileSync(
      path.join(source, `skills/${SAMPLE}/SKILL.md`),
      `---\nname: ${SAMPLE}\ndescription: leaked\n---\n\ntoken: ${token}\n`
    );

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_SOURCE: source,
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) => error.includes("secret-pattern scan hit"))
    );
    assert.isFalse(
      existsSync(path.join(sandbox.home, `.claude/skills/${SAMPLE}`))
    );

    for (const strict of ["0", "1"]) {
      const result = yield* invoke(
        [],
        envFor(sandbox, {
          SKILLS_ADAPTERS: "claude",
          SKILLS_ALLOWLIST: SAMPLE,
          SKILLS_SOURCE: source,
          SKILLS_STRICT: strict,
        })
      );
      assert.equal(result.status, strict === "1" ? 1 : 0, result.stderr);
      assert.include(result.stderr, "secret-pattern scan hit");
      assert.notInclude(result.stderr, token);
      assert.notInclude(result.stdout, token);
      const status = readStatus(sandbox);
      assert.isFalse(status.ok);
      assert.include(status.errors.join("\n"), "secret-pattern scan hit");
      assert.notInclude(readStatusText(sandbox), token);
    }
  })
);

effect("a skill without SKILL.md is refused", () =>
  Effect.gen(function* testAdapters3() {
    const sandbox = makeSandbox();
    const source = copyFixture(makeRoot());
    rmSync(path.join(source, `skills/${SAMPLE}/SKILL.md`));

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "claude",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_SOURCE: source,
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) => error.includes("missing SKILL.md"))
    );
  })
);

effect("a floating ref is rejected before any fetch", () =>
  Effect.gen(function* testSource1() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_REF: "main",
        SKILLS_SOURCE: "https://example.invalid/skills.git",
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) => error.includes("is a floating ref"))
    );
    const status = readStatus(sandbox);
    assert.equal(status.mode, "git");
    assert.equal(status.ref, "main");
    assert.equal(status.commit, "unknown");
  })
);

effect("a git source without a ref is rejected", () =>
  Effect.gen(function* testSource2() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_SOURCE: "https://example.invalid/skills.git",
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) => error.includes("SKILLS_REF is required"))
    );
    assert.equal(readStatus(sandbox).mode, "git");
  })
);

effect("an unknown adapter is rejected", () =>
  Effect.gen(function* testAdapters4() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "bogus",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isFalse(outcome.ok);
    assert.isTrue(
      outcome.errors.some((error) => error.includes("unknown adapter 'bogus'"))
    );
    assert.isFalse(existsSync(path.join(sandbox.home, ".claude/skills")));
    assert.equal(readStatus(sandbox).adapters, "bogus");
  })
);

effect("without strict, errors are recorded and the status degrades", () =>
  Effect.gen(function* testDegrade1() {
    const sandbox = makeSandbox();
    const outcome = yield* run(
      envFor(sandbox, { SKILLS_ALLOWLIST: "not-a-real-skill" })
    );

    assert.isFalse(outcome.ok);
    assert.isAbove(outcome.errors.length, 0);
    const status = readStatus(sandbox);
    assert.isFalse(status.ok);
    assert.isAbove(status.errors.length, 0);
  })
);

effect("the codex block leaves surrounding user content intact", () =>
  Effect.gen(function* testCodex1() {
    const sandbox = makeSandbox();
    mkdirSync(path.join(sandbox.home, ".codex"), { recursive: true });
    writeFileSync(
      path.join(sandbox.home, ".codex/AGENTS.md"),
      "my own notes — do not touch\n"
    );

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "codex",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isTrue(outcome.ok);
    const codex = readFileSync(
      path.join(sandbox.home, ".codex/AGENTS.md"),
      "utf-8"
    );
    assert.include(codex, "my own notes — do not touch");
    assert.equal(occurrences(codex, `agent-skills:${SAMPLE}:begin`), 1);
  })
);

effect("refreshing a Codex block preserves surrounding non-UTF-8 bytes", () =>
  Effect.gen(function* testCodexBytes() {
    const sandbox = makeSandbox();
    const file = path.join(sandbox.home, ".codex/AGENTS.md");
    mkdirSync(path.dirname(file), { recursive: true });
    const before = Buffer.from([0xe9, 0x0a]);
    const oldBlock = Buffer.from(
      `<!-- agent-skills:${SAMPLE}:begin -->\nold managed content\n<!-- agent-skills:${SAMPLE}:end -->\n`
    );
    const after = Buffer.from([0xff, 0x0d, 0x0a]);
    writeFileSync(file, Buffer.concat([before, oldBlock, after]));

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "codex",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isTrue(outcome.ok);
    const bytes = readFileSync(file);
    assert.deepEqual(
      bytes.subarray(0, before.length + after.length),
      Buffer.concat([before, after])
    );
    const updated = bytes.toString("utf-8");
    assert.notInclude(updated, "old managed content");
    assert.equal(occurrences(updated, `agent-skills:${SAMPLE}:begin`), 1);
  })
);

effect("an unowned cursor rule is skipped, not overwritten", () =>
  Effect.gen(function* testCursor1() {
    const sandbox = makeSandbox();
    const rule = path.join(
      sandbox.home,
      `.cursor/rules/agent-skills-${SAMPLE}.mdc`
    );
    mkdirSync(path.dirname(rule), { recursive: true });
    writeFileSync(rule, "my own rule — do not touch\n");

    const outcome = yield* run(
      envFor(sandbox, {
        SKILLS_ADAPTERS: "cursor",
        SKILLS_ALLOWLIST: SAMPLE,
        SKILLS_STRICT: "1",
      })
    );

    assert.isTrue(outcome.ok);
    assert.include(readFileSync(rule, "utf-8"), "my own rule — do not touch");
    assert.deepEqual(outcome.skipped, [`cursor/${SAMPLE} (unowned target)`]);
  })
);

effect("a pinned git source installs and records its commit", () =>
  Effect.gen(function* testGit1() {
    const sandbox = makeSandbox();
    const { repo, sha } = makeGitRepo();
    const env = envFor(sandbox, {
      SKILLS_ADAPTERS: "claude",
      SKILLS_ALLOWLIST: SAMPLE,
      SKILLS_REF: sha,
      SKILLS_SOURCE: `file://${repo}`,
      SKILLS_STRICT: "1",
    });

    const outcome = yield* run(env);
    assert.isTrue(outcome.ok);
    const status = readStatus(sandbox);
    assert.equal(status.mode, "git");
    assert.equal(status.ref, sha);
    assert.equal(status.commit, sha);
    assert.isTrue(
      existsSync(path.join(sandbox.home, `.claude/skills/${SAMPLE}/SKILL.md`))
    );

    const before = snapshot(path.join(sandbox.home, ".claude/skills"));
    yield* run(env);
    assert.deepEqual(
      snapshot(path.join(sandbox.home, ".claude/skills")),
      before
    );
  })
);
