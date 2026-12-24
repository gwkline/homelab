import assert from "node:assert/strict";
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
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import {
  loadWorkspaceScope,
  resolveBaseCommit,
  runWorkspaceGate,
  selectE2eChecks,
} from "./ci-workspaces.ts";

const repo = path.join(import.meta.dirname, "../..");
const forbidden = () => Effect.die("unexpected subprocess");

test("workspace scope selects transitive consumers and treats both gate paths as shared", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      const { scopeForPaths } = yield* loadWorkspaceScope(repo);
      assert.deepEqual(scopeForPaths([]), {
        console: false,
        deployer: false,
        knowledgePostgres: false,
        photos: false,
        photosRuntime: false,
        shellFixtures: false,
        typescriptFixtures: false,
        workspaces: [],
      });
      assert.deepEqual(scopeForPaths(["packages/github/src/packages.ts"]), {
        console: true,
        deployer: false,
        knowledgePostgres: false,
        photos: false,
        photosRuntime: false,
        shellFixtures: false,
        typescriptFixtures: true,
        workspaces: [
          "apps/console",
          "apps/factory/github-app",
          "packages/fixtures",
        ],
      });
      for (const input of [
        "scripts/ci/ci-gates.ts",
        "scripts/ci/ci-workspaces.ts",
        "scripts/ci/gate-cli.ts",
      ]) {
        assert.deepEqual(scopeForPaths([input]), scopeForPaths(null));
      }
      assert.equal(
        scopeForPaths(["scripts/ci/knowledge-pg.ts"]).knowledgePostgres,
        true
      );
      const unknown = scopeForPaths(["packages/unknown/src/index.ts"]);
      assert.equal(unknown.workspaces, "all");
      for (const base of [
        "cloudbeaver",
        "github-tokens",
        "headlamp",
        "kured",
        "namespaces",
        "panel-storage",
        "retained-secrets",
      ]) {
        for (const file of ["base/kustomization.yaml", "manifests.ts"]) {
          assert.deepEqual(
            scopeForPaths([`deploy/${base}/${file}`]).workspaces,
            ["scripts/ci"]
          );
        }
      }
      assert.equal(unknown.photos, true);
      assert.equal(unknown.console, false);
    }).pipe(Effect.provide(NodeServices.layer))
  ));

test("workspace base uses PR metadata or the last eligible main run and falls back on lookup errors", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      const sha = "a".repeat(40);
      const head = "b".repeat(40);
      const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
      assert.equal(
        yield* resolveBaseCommit(
          { GITHUB_EVENT_NAME: "pull_request", PR_BASE: sha },
          forbidden
        ),
        sha
      );
      assert.equal(
        yield* resolveBaseCommit({ GITHUB_EVENT_NAME: "schedule" }, forbidden),
        null
      );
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
      assert.equal(yield* resolveBaseCommit(main, lookup), sha);
      assert.deepEqual(calls, ["gh run", "git rev-parse", "git merge-base"]);
      assert.equal(
        yield* resolveBaseCommit(main, () => Effect.fail("lookup failed")),
        null
      );
      assert.equal(
        yield* resolveBaseCommit(main, () => Effect.succeed("not JSON")),
        null
      );
    }).pipe(Effect.provide(NodeServices.layer))
  ));

const allE2e = [
  "manifest_smoke",
  "bootstrap_iac",
  "apps_iac",
  "console_e2e",
  "console_runtime_e2e",
];

test("E2E scope retries changes since the last successful main push", () =>
  Effect.runPromise(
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
      assert.deepEqual(calls[4]?.slice(-3), [
        "tools/apps-iac",
        "deploy/*/base/**",
        "clusters/home",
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
  ));

test("changes to the E2E scope selector or its CLI helper select every suite", () =>
  Effect.runPromise(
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
  ));

test("E2E scope uses the PR ancestor, selects nothing on a clean diff and runs all checks without an ancestor", () =>
  Effect.runPromise(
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
  ));

test("E2E dispatch exports all scope outputs without loading workspace manifests", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ci-e2e-scope-test-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const output = path.join(cwd, "github-output");
  writeFileSync(output, "previous=value\n");
  return runWorkspaceGate(cwd, "e2e-scope", {
    cwd,
    env: { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_OUTPUT: output },
  })
    .pipe(Effect.provide(NodeServices.layer), Effect.runPromise)
    .then(() =>
      assert.equal(
        readFileSync(output, "utf-8"),
        `previous=value\n${allE2e.map((flag) => `${flag}=true\n`).join("")}`
      )
    );
});

test("workspace gate appends scope outputs, skips empty selections and rejects unknown workspaces", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-test-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const output = path.join(cwd, "github-output");
  writeFileSync(output, "previous=value\n");
  return Effect.runPromise(
    Effect.gen(function* verify() {
      yield* runWorkspaceGate(repo, "scope", {
        cwd,
        env: { GITHUB_OUTPUT: output },
      });
      assert.equal(
        readFileSync(output, "utf-8"),
        [
          "previous=value",
          "base=",
          "workspaces=all",
          "console=true",
          "knowledge_postgres=true",
          "photos=true",
          "photos_runtime=true",
          "typescript_fixtures=true",
          "shell_fixtures=true",
          "unit_tests_shard_2=true",
          "deployer=true",
          "",
        ].join("\n")
      );
      yield* runWorkspaceGate(repo, "test", {
        cwd,
        env: { CI_WORKSPACES: "[]" },
      });
      const invalid = yield* Effect.result(
        runWorkspaceGate(repo, "typecheck", {
          cwd,
          env: { CI_WORKSPACES: '["missing"]' },
        })
      );
      assert.equal(invalid._tag, "Failure");
      if (invalid._tag === "Failure") {
        assert.equal(invalid.failure.message, "Invalid CI_WORKSPACES");
      }
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("workspace typecheck passes its selected arguments and propagates a child exit", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-npm-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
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
  return Effect.runPromise(
    Effect.gen(function* verify() {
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
      assert.deepEqual(readFileSync(output, "utf-8").trim().split("\n"), [
        "exec",
        "--",
        "effect-tsgo",
        "tsc",
        "-b",
        "--incremental",
        "scripts/ci",
      ]);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.equal(result.failure._tag, "NpmExit");
        if (result.failure._tag === "NpmExit") {
          assert.equal(result.failure.code, 7);
        }
      }
    }).pipe(Effect.provide(NodeServices.layer))
  );
});

test("workspace shard one flushes native results in command order and skips Vitest on failure", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-shard-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(
    path.join(cwd, "npm"),
    [
      "#!/bin/sh",
      'printf "out: %s\\n" "$*"',
      'printf "err: %s\\n" "$*" >&2',
      'if [ "$3" = "apps/knowledge" ]; then exit 7; fi',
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
        CI_VITEST_SHARD: "1/2",
        CI_WORKSPACES: "all",
        PATH: cwd,
      },
    }
  );
  assert.equal(child.status, 7);
  assert.equal(child.stderr, "");
  assert.deepEqual(
    child.stdout.split("\n").filter((line) => line.startsWith("> npm ")),
    [
      "> npm run test:ci-scripts",
      "> npm test -w apps/knowledge",
      "> npm test -w apps/knowledge-embedder",
      "> npm test -w apps/factory/collector",
      "> npm test -w apps/factory/github-app",
      "> npm run test:knowledge-context -w apps/factory/orchestrator",
    ]
  );
  assert.match(child.stdout, /^err: test -w apps\/knowledge$/mu);
  assert.doesNotMatch(child.stdout, /vitest/u);
});
