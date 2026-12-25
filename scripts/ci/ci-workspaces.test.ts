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

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import {
  loadWorkspaceScope,
  resolveBaseCommit,
  runWorkspaceGate,
} from "./ci-workspaces.ts";

const repo = path.join(import.meta.dirname, "../..");
const forbidden = () => Effect.die("unexpected subprocess");

it.live(
  "workspace scope selects transitive consumers and treats both gate paths as shared",
  () =>
    Effect.gen(function* verify() {
      const { scopeForPaths } = yield* loadWorkspaceScope(repo);
      expect(scopeForPaths([])).toStrictEqual({
        console: false,
        deployer: false,
        knowledgePostgres: false,
        photos: false,
        photosRuntime: false,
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
        expect(scopeForPaths([input])).toStrictEqual(scopeForPaths(null));
      }
      expect(
        scopeForPaths(["models/email-classifier/fetch/export-gmail.ts"])
          .workspaces
      ).toStrictEqual(["apps/email-triage"]);
      expect(
        scopeForPaths(["scripts/ci/knowledge-pg.ts"]).knowledgePostgres
      ).toBe(true);
      const unknown = scopeForPaths(["packages/unknown/src/index.ts"]);
      expect(unknown.workspaces).toBe("all");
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
          expect(
            scopeForPaths([`deploy/${base}/${file}`]).workspaces
          ).toStrictEqual(["scripts/ci"]);
        }
      }
      expect(unknown.photos).toBe(true);
      expect(unknown.console).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer))
);

it.live(
  "each new typed manifest base selects drift tests for builder-only and YAML-only changes",
  () =>
    Effect.gen(function* verify() {
      const { scopeForPaths } = yield* loadWorkspaceScope(repo);
      for (const base of [
        "chat-model",
        "deployer",
        "email-triage",
        "executor",
        "grafana",
        "image-policy",
        "nas-backup",
        "operator-policies",
        "t3code-desktop",
        "tailscale",
        "work-docker-vm",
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

it(
  "workspace shard one flushes native results in command order and skips Vitest on failure",
  { timeout: 30_000 },
  (t) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "ci-workspaces-shard-"));
    t.onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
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
    expect(child.status).toBe(7);
    expect(child.stderr).toBe("");
    expect(
      child.stdout.split("\n").filter((line) => line.startsWith("> npm "))
    ).toStrictEqual([
      "> npm run test:ci-scripts",
      "> npm test -w apps/knowledge",
      "> npm test -w apps/knowledge-embedder",
      "> npm test -w apps/factory/collector",
      "> npm test -w apps/factory/github-app",
      "> npm run test:knowledge-context -w apps/factory/orchestrator",
    ]);
    expect(child.stdout).toMatch(/^err: test -w apps\/knowledge$/mu);
    expect(child.stdout).not.toMatch(/vitest/u);
  }
);
