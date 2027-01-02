import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Data, Effect } from "effect";
import { onTestFinished } from "vitest";

import {
  fixtureSuiteInputs,
  loadWorkspaceScope,
  resolveBaseCommit,
  runWorkspaceGate,
  selectE2eChecks,
} from "./ci-workspaces.ts";
import { fixtureLanes, typescriptFixtureSuites } from "./lanes.ts";

const repo = path.join(import.meta.dirname, "../..");
const forbidden = () => Effect.die("unexpected subprocess");

it.live(
  "workspace scope selects transitive consumers and treats the selector paths as shared",
  () =>
    Effect.gen(function* verify() {
      const { scopeForPaths } = yield* loadWorkspaceScope(repo);
      expect(scopeForPaths([])).toStrictEqual({
        console: false,
        deployer: false,
        knowledgePostgres: false,
        photos: false,
        photosRuntime: false,
        renovate: false,
        shellFixtures: false,
        typescriptFixtures: false,
        workspaces: [],
      });
      expect(scopeForPaths(["packages/github/src/packages.ts"])).toStrictEqual({
        console: true,
        deployer: false,
        knowledgePostgres: false,
        photos: false,
        photosRuntime: false,
        renovate: false,
        shellFixtures: false,
        typescriptFixtures: true,
        workspaces: ["apps/console", "packages/fixtures"],
      });
      // Their own tests cover these; `check` also runs the gates every time.
      for (const input of [
        "scripts/ci/ci-gates.ts",
        "scripts/ci/vitest-sequencer.ts",
      ]) {
        expect(scopeForPaths([input]).workspaces).toStrictEqual(["scripts/ci"]);
      }
      for (const input of [
        "scripts/ci/ci-workspaces.ts",
        "scripts/ci/gate-cli.ts",
      ]) {
        expect(scopeForPaths([input])).toStrictEqual({
          ...scopeForPaths(null),
          renovate: false,
        });
      }
      expect(
        scopeForPaths(["models/email-classifier/fetch/export-gmail.ts"])
          .workspaces
      ).toStrictEqual(["apps/email-triage"]);
      expect(
        scopeForPaths(["scripts/ci/knowledge-pg.ts"]).knowledgePostgres
      ).toBe(true);
      for (const input of [
        "apps/knowledge/tests/postgres/Dockerfile",
        "packages/domain/src/index.ts",
        "packages/pg/src/index.ts",
        "packages/process/src/index.ts",
        "package.json",
        "bun.lock",
        "bunfig.toml",
        ".npmrc",
        ".github/workflows/ci.yaml",
        "scripts/ci/install-bun.sh",
        "scripts/ci/knowledge-pg.ts",
      ]) {
        const scope = scopeForPaths([input]);
        expect(scope.knowledgePostgres, input).toBe(true);
        expect(
          scope.workspaces === "all" ||
            scope.workspaces.includes("apps/knowledge"),
          input
        ).toBe(true);
      }
      const unknown = scopeForPaths(["packages/unknown/src/index.ts"]);
      expect(unknown.workspaces).toBe("all");
      for (const base of [
        "github-tokens",
        "kured",
        "namespaces",
        "panel-storage",
        "retained-secrets",
      ]) {
        for (const file of ["base/kustomization.yaml", "manifests.ts"]) {
          expect(
            scopeForPaths([`deploy/${base}/${file}`]).workspaces
          ).toStrictEqual(["scripts/ci"]);
        }
      }
      for (const file of [
        "base/cluster.yaml",
        "base/backup.yaml",
        "manifests.ts",
      ]) {
        expect(
          scopeForPaths([`deploy/postgres/${file}`]).workspaces
        ).toStrictEqual(["scripts/ci", "tools/apps-iac"]);
      }
      expect(unknown.photos).toBe(true);
      expect(unknown.console).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer))
);

it.live("verify scopes only the rendered and personal-skills contracts", () =>
  Effect.gen(function* verify() {
    const { scopeForPaths, verifyScopeForPaths } =
      yield* loadWorkspaceScope(repo);
    const verifyScope = (paths: readonly string[] | null, rawPaths = paths) => {
      const { kustomize, personalSkills } = verifyScopeForPaths(
        rawPaths,
        scopeForPaths(paths).workspaces
      );
      return [kustomize, personalSkills];
    };
    for (const input of [
      "apps/knowledge/server/index.ts",
      "packages/domain/src/index.ts",
      "tools/personal-skills-extra/src/index.ts",
    ]) {
      expect(verifyScope([input]), input).toEqual([false, false]);
    }
    for (const input of [
      "clusters/home/base/kustomization.yaml",
      "deploy/components/labels/kustomization.yaml",
      "deploy/tailscale/tests/exposure.test.ts",
    ]) {
      expect(verifyScope([input]), input).toEqual([true, false]);
    }
    for (const input of [
      "examples/personal-skills-fixture/skills.yaml",
      "tools/personal-skills/src/install.ts",
    ]) {
      expect(verifyScope([input]), input).toEqual([false, true]);
    }
    for (const input of [
      ".github/workflows/ci.yaml",
      "apps/knowledge/package.json",
      "packages/process/src/live.ts",
      "packages/unknown/src/index.ts",
      "scripts/ci/verify-kustomize-scope.ts",
      "scripts/verify.sh",
      "tools/fetch-pinned/src/pins.ts",
      "tsconfig.check.json",
      "vitest.config.ts",
    ]) {
      expect(verifyScope([input]), input).toEqual([true, true]);
    }
    expect(verifyScope(null)).toEqual([true, true]);
    expect(verifyScope(["apps/knowledge"], ["bun.lock"])).toEqual([true, true]);
  }).pipe(Effect.provide(NodeServices.layer))
);

it.live("Photos scopes image policy changes only when home renders them", () =>
  Effect.gen(function* verify() {
    const { scopeForPaths } = yield* loadWorkspaceScope(repo);
    const nonRendered = [
      "deploy/image-policy/manifests.ts",
      "deploy/image-policy/README.md",
      "deploy/deployer/README.md",
      "docs/adr/adr-004-cosign-admission-verification.md",
    ];
    expect(scopeForPaths(nonRendered)).toMatchObject({
      photos: false,
      typescriptFixtures: true,
    });
    expect(
      scopeForPaths([
        ...nonRendered,
        "deploy/image-policy/base/clusterimagepolicy.yaml",
      ])
    ).toMatchObject({ photos: true, typescriptFixtures: true });
    expect(scopeForPaths(["scripts/ci/lanes.ts"]).photos).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer))
);

it.live(
  "each new typed manifest base selects drift tests for builder-only and YAML-only changes",
  () =>
    Effect.gen(function* verify() {
      const { scopeForPaths } = yield* loadWorkspaceScope(repo);
      for (const base of [
        "chat-model",
        "cliproxyapi",
        "deployer",
        "email-classifier",
        "email-triage",
        "executor",
        "image-policy",
        "loki",
        "nas-backup",
        "operator-policies",
        "photos",
        "t3code",
        "t3code-desktop",
        "tailscale",
        "victoriametrics",
        "work-docker-vm",
        "work-t3code",
        "work-t3code-desktop",
      ]) {
        for (const file of ["base/kustomization.yaml", "manifests.ts"]) {
          const input = `deploy/${base}/${file}`;
          expect(scopeForPaths([input]).workspaces, input).toContain(
            "scripts/ci"
          );
        }
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

it.live(
  "workspace base uses PR metadata or the last eligible main run and falls back on lookup errors",
  () =>
    Effect.gen(function* verify() {
      const sha = "a".repeat(40);
      const head = "b".repeat(40);
      const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
      expect(
        yield* resolveBaseCommit(
          { GITHUB_EVENT_NAME: "pull_request", PR_BASE: sha },
          forbidden
        )
      ).toBe(sha);
      expect(
        yield* resolveBaseCommit({ GITHUB_EVENT_NAME: "schedule" }, forbidden)
      ).toBe(null);
      const calls: string[] = [];
      const lookup = (command: string, [first]: string[]) => {
        calls.push(`${command} ${first}`);
        if (command === "gh") {
          return Effect.succeed(
            `[{"event":"pull_request","headSha":"${head}"},{"event":"push","headSha":"${sha}"}]`
          );
        }
        return Effect.succeed(first === "rev-parse" ? `${head}\n` : "");
      };
      expect(yield* resolveBaseCommit(main, lookup)).toBe(sha);
      expect(calls).toStrictEqual([
        "gh run",
        "git rev-parse",
        "git merge-base",
      ]);
      expect(
        yield* resolveBaseCommit(main, () => Effect.fail("lookup failed"))
      ).toBe(null);
      expect(
        yield* resolveBaseCommit(main, () => Effect.succeed("not JSON"))
      ).toBe(null);
    }).pipe(Effect.provide(NodeServices.layer))
);

it.live("workspace base validates a prefetched SHA without calling gh", () =>
  Effect.gen(function* verify() {
    const sha = "a".repeat(40);
    const head = "b".repeat(40);
    const env = {
      CI_PREFETCHED_LAST_GREEN_SHA: sha,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/main",
    };
    const calls: string[][] = [];
    const git = (command: string, args: string[]) => {
      if (command !== "git") {
        return forbidden();
      }
      calls.push(args);
      return Effect.succeed(args[0] === "rev-parse" ? `${head}\n` : "");
    };
    expect(yield* resolveBaseCommit(env, git)).toBe(sha);
    expect(calls).toStrictEqual([
      ["rev-parse", "HEAD"],
      ["merge-base", "--is-ancestor", sha, "HEAD"],
    ]);
    expect(
      yield* resolveBaseCommit(
        { ...env, CI_PREFETCHED_LAST_GREEN_SHA: "" },
        forbidden
      )
    ).toBe(null);
    expect(
      yield* resolveBaseCommit(
        { ...env, CI_PREFETCHED_LAST_GREEN_SHA: "invalid" },
        forbidden
      )
    ).toBe(null);
  }).pipe(Effect.provide(NodeServices.layer))
);

const allE2e = [
  "manifest_smoke",
  "bootstrap_iac",
  "apps_iac",
  "console_e2e",
  "console_runtime_e2e",
];

it.live("E2E scope retries changes since the last successful main push", () =>
  Effect.gen(function* verify() {
    const base = "a".repeat(40);
    const calls: string[][] = [];
    const exec = (command: string, args: string[]) => {
      calls.push([command, ...args]);
      if (command === "gh") {
        return Effect.succeed(`${base}\n`);
      }
      return args.includes("packages/domain")
        ? Effect.fail("changed")
        : Effect.succeed("");
    };
    assert.deepEqual(
      yield* selectE2eChecks({ GITHUB_EVENT_NAME: "push" }, exec),
      ["console_runtime_e2e"]
    );
    assert.deepEqual(calls[0], [
      "gh",
      "run",
      "list",
      "--workflow",
      "e2e.yaml",
      "--branch",
      "main",
      "--event",
      "push",
      "--status",
      "success",
      "--limit",
      "1",
      "--json",
      "headSha",
      "--jq",
      '.[0].headSha // ""',
    ]);
    assert.deepEqual(calls[1], [
      "git",
      "merge-base",
      "--is-ancestor",
      base,
      "HEAD",
    ]);
    assert.equal(calls.slice(2).length, allE2e.length);
    assert.deepEqual(calls[4]?.slice(-8), [
      "tools/apps-iac",
      "deploy/*/base/**",
      "clusters/home",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ":(exclude,glob)**/*.md",
      ":(exclude,glob)deploy/*/tests/**",
    ]);
    for (const diff of calls.slice(2)) {
      assert.deepEqual(diff.slice(0, 7), [
        "git",
        "diff",
        "--quiet",
        base,
        "HEAD",
        "--",
        ".github/workflows/e2e.yaml",
      ]);
    }
  })
);

it.live(
  "changes to the E2E scope selector or its CLI helper select every suite",
  () =>
    Effect.gen(function* verify() {
      const env = {
        GITHUB_EVENT_NAME: "pull_request",
        PR_BASE: "a".repeat(40),
      };
      for (const changed of [
        "scripts/ci/ci-workspaces.ts",
        "scripts/ci/gate-cli.ts",
      ]) {
        const diff = (_command: string, args: string[]) =>
          args[0] === "diff" && args.includes(changed)
            ? Effect.fail("changed")
            : Effect.succeed("");
        assert.deepEqual(yield* selectE2eChecks(env, diff), allE2e, changed);
      }
    })
);

it.live("dependency-only changes select every suite", () =>
  Effect.gen(function* verify() {
    const env = {
      GITHUB_EVENT_NAME: "pull_request",
      PR_BASE: "a".repeat(40),
    };
    for (const changed of ["package.json", "bun.lock", "bunfig.toml"]) {
      const diff = (_command: string, args: string[]) =>
        args[0] === "diff" && args.includes(changed)
          ? Effect.fail("changed")
          : Effect.succeed("");
      assert.deepEqual(yield* selectE2eChecks(env, diff), allE2e, changed);
    }
  })
);

it.live(
  "E2E scope uses the PR ancestor, selects nothing on a clean diff and runs all checks without an ancestor",
  () =>
    Effect.gen(function* verify() {
      const pr = { GITHUB_EVENT_NAME: "pull_request", PR_BASE: "a".repeat(40) };
      const clean = (command: string, args: string[]) => {
        assert.equal(command, "git");
        assert.equal(args[2], pr.PR_BASE);
        return Effect.succeed("");
      };
      assert.deepEqual(yield* selectE2eChecks(pr, clean), []);
      assert.deepEqual(
        yield* selectE2eChecks(pr, () => Effect.fail("not an ancestor")),
        allE2e
      );
      assert.deepEqual(
        yield* selectE2eChecks({ GITHUB_EVENT_NAME: "push" }, () =>
          Effect.succeed("")
        ),
        allE2e
      );
      const lookupFailure = new Error("lookup failed");
      const failed = yield* Effect.result(
        selectE2eChecks({ GITHUB_EVENT_NAME: "push" }, () =>
          Effect.fail(lookupFailure)
        )
      );
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure") {
        assert.equal(failed.failure, lookupFailure);
      }
    })
);

class ExecFailed extends Data.TaggedError("ExecFailed")<{
  readonly cause: unknown;
}> {}

it.live("E2E scope ignores Markdown and deploy tests", (t) =>
  Effect.gen(function* verify() {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-e2e-inputs-test-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
    const commit = (...files: string[]) => {
      for (const file of files) {
        mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(cwd, file), `${file}\n`, { flag: "a" });
      }
      git("add", "-A");
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-qm",
        "change"
      );
      return git("rev-parse", "HEAD");
    };
    const select = (base: string) =>
      selectE2eChecks(
        { GITHUB_EVENT_NAME: "pull_request", PR_BASE: base },
        (command, args) =>
          Effect.try({
            catch: (cause) => new ExecFailed({ cause }),
            try: () => execFileSync(command, args, { cwd, encoding: "utf-8" }),
          })
      );
    git("init", "-q");
    const start = commit("seed");
    const ignored = commit(
      "deploy/hermes/README.md",
      "deploy/hermes/base/notes.md",
      "deploy/hermes/tests/render.test.ts",
      "deploy/deployer/tests/golden/deploy.json",
      "clusters/home/README.md",
      "apps/console/README.md",
      "tools/apps-iac/README.md"
    );
    assert.deepEqual(yield* select(start), []);
    commit("deploy/hermes/base/app.yaml", "deploy/hermes/README.md");
    assert.deepEqual(yield* select(ignored), ["manifest_smoke", "apps_iac"]);
  })
);

it.live(
  "E2E dispatch exports all scope outputs without loading workspace manifests",
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-e2e-scope-test-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const output = path.join(cwd, "github-output");
    writeFileSync(output, "previous=value\n");
    return Effect.gen(function* verify() {
      yield* runWorkspaceGate(cwd, "e2e-scope", {
        cwd,
        env: { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_OUTPUT: output },
      });
      expect(readFileSync(output, "utf-8")).toBe(
        `previous=value\n${allE2e.map((flag) => `${flag}=true\n`).join("")}`
      );
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.live(
  "workspace gate appends scope outputs, skips empty selections and rejects unknown workspaces",
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-test-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const output = path.join(cwd, "github-output");
    writeFileSync(output, "previous=value\n");
    return Effect.gen(function* verify() {
      yield* runWorkspaceGate(repo, "scope", {
        cwd,
        env: { GITHUB_OUTPUT: output },
      });
      expect(readFileSync(output, "utf-8")).toBe(
        [
          "previous=value",
          "base=",
          "workspaces=all",
          "console=true",
          "knowledge_postgres=true",
          "photos=true",
          "photos_runtime=true",
          "renovate=true",
          "typescript_fixtures=true",
          "fixture_suites=all",
          "shell_fixtures=true",
          "deployer=true",
          "verify_kustomize=true",
          "verify_personal_skills=true",
          "",
        ].join("\n")
      );
      yield* runWorkspaceGate(repo, "test", {
        cwd,
        env: { CI_WORKSPACES: "[]" },
      });
      yield* runWorkspaceGate(repo, "scope", {
        cwd,
        env: {
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_OUTPUT: output,
          PR_BASE: "0".repeat(40),
        },
      });
      expect(
        readFileSync(output, "utf-8").match(/^renovate=true$/gmu)
      ).toHaveLength(2);
      const invalid = yield* Effect.result(
        runWorkspaceGate(repo, "typecheck", {
          cwd,
          env: { CI_WORKSPACES: '["missing"]' },
        })
      );
      expect(invalid._tag).toBe("Failure");
      if (invalid._tag === "Failure") {
        expect(invalid.failure.message).toBe("Invalid CI_WORKSPACES");
      }
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.live(
  "workspace typecheck passes its selected arguments and propagates a child exit",
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-npm-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const bin = path.join(cwd, "bin");
    mkdirSync(bin);
    const output = path.join(cwd, "args");
    writeFileSync(
      path.join(bin, "npm"),
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$TEST_ARGS"\nexit 7\n',
      {
        mode: 0o755,
      }
    );
    return Effect.gen(function* verify() {
      const result = yield* Effect.result(
        runWorkspaceGate(repo, "typecheck", {
          cwd,
          env: {
            CI_WORKSPACES: '["scripts/ci"]',
            PATH: bin,
            TEST_ARGS: output,
          },
        })
      );
      expect(readFileSync(output, "utf-8").trim().split("\n")).toStrictEqual([
        "exec",
        "--",
        "effect-tsgo",
        "tsc",
        "-b",
        "--incremental",
        "scripts/ci",
      ]);
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("NpmExit");
        if (result.failure._tag === "NpmExit") {
          expect(result.failure.code).toBe(7);
        }
      }
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.each([
  ["true", '["apps/photos"]', 0, ""],
  ["false", '["apps/photos"]', 0, "test --workspace apps/photos\n"],
  [undefined, '["apps/photos"]', 0, "test --workspace apps/photos\n"],
  [
    "true",
    '["apps/photos","tools/t3code"]',
    7,
    "test --workspace tools/t3code\n",
  ],
] as const)(
  "scoped unit tests dispatch Photos with CI_PHOTOS=%s and workspaces %s",
  { timeout: 30_000 },
  (photos, selection, exitCode, stdout) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-photos-"));
    onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    writeFileSync(
      path.join(cwd, "npm"),
      '#!/bin/sh\nprintf "%s\\n" "$*"\nexit "$TEST_EXIT"\n',
      { mode: 0o755 }
    );

    const child = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "ci-workspaces.ts"), "test"],
      {
        cwd,
        encoding: "utf-8",
        env: {
          ...process.env,
          CI_PHOTOS: photos,
          CI_WORKSPACES: selection,
          PATH: cwd,
          TEST_EXIT: String(exitCode),
        },
      }
    );
    expect(child.status).toBe(exitCode);
    expect(child.stdout).toBe(stdout);
    if (photos === "true") {
      const lanes = fixtureLanes["photos-fixtures"];
      expect(
        lanes
          .flatMap(({ commands }) => commands)
          .filter((command) => command.includes("apps/photos"))
      ).toStrictEqual([["npm", "test", "-w", "apps/photos"]]);
    }
  }
);

it.each([0, 7])(
  "workspace full tests run npm test without sharding (exit %i)",
  { timeout: 30_000 },
  (exitCode) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-full-"));
    onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    writeFileSync(
      path.join(cwd, "npm"),
      [
        "#!/bin/sh",
        'printf "out: %s\\n" "$*"',
        'printf "err: %s\\n" "$*" >&2',
        'exit "$TEST_EXIT"',
        "",
      ].join("\n"),
      { mode: 0o755 }
    );

    const child = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "ci-workspaces.ts"), "test"],
      {
        cwd,
        encoding: "utf-8",
        env: {
          ...process.env,
          CI_PHOTOS: "true",
          CI_WORKSPACES: "all",
          PATH: cwd,
          TEST_EXIT: String(exitCode),
        },
      }
    );
    expect(child.status).toBe(exitCode);
    expect(child.stdout).toBe("out: test\n");
    expect(child.stderr).toBe("err: test\n");
  }
);

it.live("TypeScript fixture suites follow what each one reads", () =>
  Effect.gen(function* verify() {
    const { selectFixtureSuites } = yield* loadWorkspaceScope(repo);
    expect(Object.keys(fixtureSuiteInputs).toSorted()).toStrictEqual(
      [...typescriptFixtureSuites].toSorted()
    );
    expect(selectFixtureSuites(["tools/t3code/tests/cli.test.ts"])).toBe(
      "tools/t3code"
    );
    expect(selectFixtureSuites(["tools/workspace/src/run-job.ts"])).toBe(
      "tools/t3code,tools/workspace"
    );
    expect(selectFixtureSuites(["tools/postgres-ops/src/backup.ts"])).toBe(
      "tools/postgres-ops"
    );
    // Unrelated files do not widen the selection.
    expect(
      selectFixtureSuites(["README.md", "tools/t3code/package.json"])
    ).toBe("tools/t3code");
    expect(selectFixtureSuites(["deploy/tailscale/base/acl.yaml"])).toBe(
      "deploy/policies,deploy/tailscale,tools/apps-iac"
    );
    expect(
      selectFixtureSuites([
        "tools/t3code/src/cli.ts",
        "packages/domain/src/index.ts",
      ])
    ).toBe("apps/shared,deploy/policies,render,tools/apps-iac,tools/t3code");
    expect(
      selectFixtureSuites([
        "tools/t3code/src/cli.ts",
        "packages/domain/src/scheduling.ts",
      ])
    ).toBe("apps/shared,deploy/policies,render,tools/apps-iac,tools/t3code");
    for (const paths of [
      null,
      [".github/workflows/ci.yaml"],
      ["bun.lock"],
      ["vitest.config.ts"],
      ["scripts/ci/lanes.ts"],
      ["scripts/ci/fixtures.vitest.config.ts"],
      ["tools/fetch-pinned/src/main.ts"],
      ["packages/unknown/src/index.ts"],
      // A fixture input that no suite lists.
      ["tools/t3code/src/cli.ts", "scripts/ci/vitest-sequencer.ts"],
    ]) {
      expect(selectFixtureSuites(paths)).toBe("all");
    }
  }).pipe(Effect.provide(NodeServices.layer))
);

it.live("every narrow fixture suite input starts the TypeScript job", () =>
  Effect.gen(function* verify() {
    const { scopeForPaths, selectFixtureSuites } =
      yield* loadWorkspaceScope(repo);
    for (const input of [
      ...Object.values(fixtureSuiteInputs)
        .flat()
        // Whole trees: only some of their files start the job.
        .filter((root) => root !== "clusters" && root !== "deploy"),
      "scripts/ci/vitest-sequencer.ts",
    ]) {
      expect(scopeForPaths([input]).typescriptFixtures, input).toBeTruthy();
    }
    expect(selectFixtureSuites(["tools/egress-smoke/src/canary.ts"])).toBe(
      "deploy/policies"
    );
    expect(selectFixtureSuites(["scripts/ci/vitest-sequencer.ts"])).toBe("all");
  }).pipe(Effect.provide(NodeServices.layer))
);

const lockfile = (workspaces: Record<string, object>, packages: object) =>
  `${JSON.stringify({ lockfileVersion: 2, packages, workspaces }, null, 2).replace(/\}\n\}$/u, "},\n}")}\n`;
const link = (name: string) => [`@homelab/${name}@workspace:packages/${name}`];
const yaml = ["yaml@2.9.1"];
const tsconfig = (names: string[], extra = {}) =>
  JSON.stringify({
    ...extra,
    files: [],
    references: names.map((name) => ({ path: `packages/${name}` })),
  });
const vitestConfig = (names: string[], isolate = false) =>
  [
    "export default {",
    `  isolate: ${isolate},`,
    "  projects: [",
    ...names.map((name) => `    "packages/${name}",`),
    "  ],",
    "};",
    "",
  ].join("\n");
const manifest = (name: string, dependencies = {}) =>
  JSON.stringify({ dependencies, name: `@homelab/${name}` });

const baseFiles = {
  "bun.lock": lockfile(
    {
      "": {},
      "packages/a": { name: "@homelab/a" },
      "packages/b": {
        dependencies: { yaml: "2.9.1" },
        name: "@homelab/b",
      },
    },
    { "@homelab/a": link("a"), "@homelab/b": link("b"), yaml }
  ),
  "packages/a/package.json": manifest("a"),
  "packages/b/package.json": manifest("b", { yaml: "2.9.1" }),
  "tsconfig.check.json": tsconfig(["a", "b"]),
  "vitest.config.ts": vitestConfig(["a", "b"]),
};
const addedDependency = {
  "bun.lock": lockfile(
    {
      "": {},
      "packages/a": {
        dependencies: { yaml: "2.9.1" },
        name: "@homelab/a",
      },
      "packages/b": {
        dependencies: { yaml: "2.9.1" },
        name: "@homelab/b",
      },
    },
    { "@homelab/a": link("a"), "@homelab/b": link("b"), yaml }
  ),
  "packages/a/package.json": manifest("a", { yaml: "2.9.1" }),
};
const newPackage = {
  "bun.lock": lockfile(
    {
      "": {},
      "packages/a": { name: "@homelab/a" },
      "packages/b": {
        dependencies: { yaml: "2.9.1" },
        name: "@homelab/b",
      },
      "packages/c": { name: "@homelab/c" },
    },
    {
      "@homelab/a": link("a"),
      "@homelab/b": link("b"),
      "@homelab/c": link("c"),
      yaml,
    }
  ),
  "packages/c/package.json": JSON.stringify({
    name: "@homelab/c",
    scripts: { test: "vitest run" },
  }),
  "tsconfig.check.json": tsconfig(["a", "b", "c"]),
  "vitest.config.ts": vitestConfig(["a", "b", "c"]),
};

// The `changes` sparse checkout, as the workflow declares it.
const changesSparseCheckout = () => {
  const workflow = readFileSync(
    path.join(repo, ".github/workflows/ci.yaml"),
    "utf-8"
  );
  const block = workflow.match(/sparse-checkout: \|\n(?<paths>(?: {12}.*\n)+)/u)
    ?.groups?.paths;
  assert.ok(block, "changes sparse checkout not found");
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
};

it.live.each([
  ["a workspace dependency", addedDependency, ["packages/a"]],
  ["a new package", newPackage, ["packages/c"]],
  [
    "a new package without a Vitest project",
    { ...newPackage, "vitest.config.ts": baseFiles["vitest.config.ts"] },
    ["packages/c"],
  ],
  [
    "a new package without a test script",
    { ...newPackage, "packages/c/package.json": manifest("c") },
    "all",
  ],
  [
    "a changed resolution",
    {
      ...addedDependency,
      "bun.lock": addedDependency["bun.lock"].replace(
        "yaml@2.9.1",
        "yaml@2.9.2"
      ),
    },
    "all",
  ],
  [
    "a new package and another tsconfig edit",
    {
      ...newPackage,
      "tsconfig.check.json": tsconfig(["a", "b", "c"], { strict: false }),
    },
    "all",
  ],
  [
    "a new package and another Vitest edit",
    { ...newPackage, "vitest.config.ts": vitestConfig(["a", "b", "c"], true) },
    "all",
  ],
  [
    "a project added without a new package",
    {
      ...addedDependency,
      "vitest.config.ts": vitestConfig(["a", "b", "a"]),
    },
    "all",
  ],
  ["the Renovate config", { "renovate.json": "{}\n" }, []],
] as const)(
  "changes, tests and check agree on the scope of %s",
  ([, change, expected]) =>
    Effect.gen(function* verify() {
      const temp = mkdtempSync(path.join(tmpdir(), "ci-workspaces-parity-"));
      onTestFinished(() => rmSync(temp, { force: true, recursive: true }));
      const origin = path.join(temp, "origin");
      mkdirSync(origin);
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf-8",
          env: {
            ...process.env,
            GIT_AUTHOR_EMAIL: "ci@example.com",
            GIT_AUTHOR_NAME: "ci",
            GIT_COMMITTER_EMAIL: "ci@example.com",
            GIT_COMMITTER_NAME: "ci",
            GIT_CONFIG_GLOBAL: "/dev/null",
          },
        }).trim();
      const commit = (files: Record<string, string>) => {
        for (const [file, text] of Object.entries(files)) {
          mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
          writeFileSync(path.join(origin, file), text);
        }
        git(origin, "add", ...Object.keys(files));
        git(origin, "commit", "-qm", "change");
        return git(origin, "rev-parse", "HEAD");
      };
      git(origin, "init", "-q");
      git(origin, "config", "uploadpack.allowFilter", "true");
      const base = commit(baseFiles);
      commit(change);
      const clone = (name: string, ...args: string[]) => {
        const dir = path.join(temp, name);
        git(temp, "clone", "-q", ...args, `file://${origin}`, dir);
        return dir;
      };
      const changes = clone("changes", "--filter=blob:none", "--no-checkout");
      git(
        changes,
        "sparse-checkout",
        "set",
        "--no-cone",
        ...changesSparseCheckout()
      );
      git(changes, "checkout", "-q");
      const checkouts = [
        changes,
        // tests on a PR, and check with full history.
        clone("tests", "--depth=2"),
        clone("check"),
      ];
      const scopes = checkouts.map((cwd) => {
        const output = `${cwd}.output`;
        writeFileSync(output, "");
        return runWorkspaceGate(cwd, "scope", {
          cwd,
          env: {
            GITHUB_EVENT_NAME: "pull_request",
            GITHUB_OUTPUT: output,
            PR_BASE: base,
          },
        }).pipe(Effect.map(() => readFileSync(output, "utf-8")));
      });
      const outputs = yield* Effect.all(scopes);
      expect(outputs[1]).toBe(outputs[0]);
      expect(outputs[2]).toBe(outputs[0]);
      const selection = outputs[0]?.match(/^workspaces=(?<value>.*)$/mu)?.groups
        ?.value;
      expect(selection).toBe(
        expected === "all"
          ? "all"
          : `[${expected.map((workspace) => `"${workspace}"`).join(",")}]`
      );
      expect(outputs[0]).toContain(
        `renovate=${Object.hasOwn(change, "renovate.json")}\n`
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  { timeout: 30_000 }
);
