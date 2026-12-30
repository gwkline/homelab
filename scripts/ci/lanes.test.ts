import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Console, Effect } from "effect";

import fixturesConfig from "./fixtures.vitest.config.ts";
import {
  fixtureLanes,
  parseSuiteSelection,
  rootTestFixtureProjects,
  runFixtureLanes,
  runLanes,
  selectFixtureLanes,
  typescriptFixtureSuites,
  typescriptLanes,
} from "./lanes.ts";
import type { FixtureSuite } from "./lanes.ts";

const run = (lanes: Parameters<typeof runLanes>[0]) => {
  const log: unknown[][] = [];
  return runLanes(lanes).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(Console.Console, {
      ...console,
      log: (...args: unknown[]) => log.push(args),
    }),
    Effect.map((code) => ({ code, log: log.flat() })),
    Effect.runPromise
  );
};

const node = (script: string) => [process.execPath, "-e", script] as const;

it("fixture lanes run commands in order and publish one group per lane", () =>
  run([
    {
      commands: [node('console.log("first")'), node('console.error("second")')],
      name: "one",
    },
    { commands: [node('console.log("third")')], name: "two" },
  ]).then((result) =>
    assert.deepEqual(result, {
      code: 0,
      log: [
        "::group::one",
        "first",
        "second",
        "::endgroup::",
        "::group::two",
        "third",
        "::endgroup::",
      ],
    })
  ));

it("no lanes succeed without logging", () =>
  run([]).then((result) => assert.deepEqual(result, { code: 0, log: [] })));

it("lane failures stop later commands but do not cancel siblings", () =>
  run([
    {
      commands: [
        node('console.error("fixture failed"); process.exitCode = 7'),
        node('console.log("should not run")'),
      ],
      name: "failed fixture",
    },
    {
      commands: [["./scripts/ci/nonexistent-fixture-command"]],
      name: "missing command",
    },
    { commands: [node('console.log("still ran")')], name: "sibling" },
  ]).then(({ code, log }) => {
    assert.equal(code, 7);
    assert.deepEqual(log, [
      "::group::failed fixture",
      "fixture failed",
      "::endgroup::",
      "::error::failed fixture failed (exit 7)",
      "::group::missing command",
      log[5],
      "::endgroup::",
      "::error::missing command failed (exit 1)",
      "::group::sibling",
      "still ran",
      "::endgroup::",
    ]);
    assert.match(
      String(log[5]),
      /^Failed to run \.\/scripts\/ci\/nonexistent-fixture-command:/u
    );
  }));

it("unknown fixture lane sets are rejected", () =>
  assert.rejects(
    runFixtureLanes().pipe(
      Effect.provide(NodeServices.layer),
      Effect.runPromise
    ),
    /Expected typescript-fixtures, photos-fixtures or shell-fixtures/u
  ));

const commandsFor = (...suites: FixtureSuite[]) =>
  typescriptLanes(new Set(suites)).flatMap((lane) =>
    lane.commands.map((command) => command.join(" "))
  );

it("a selection runs only its own suites", () => {
  assert.deepEqual(commandsFor("tools/t3code"), [
    "node_modules/.bin/vitest run --config scripts/ci/fixtures.vitest.config.ts --project tools/t3code",
  ]);
  assert.deepEqual(commandsFor("tools/postgres-ops"), [
    "npm --prefix tools/postgres-ops test",
  ]);
  for (const suite of typescriptFixtureSuites) {
    assert.ok(commandsFor(suite).length > 0, `${suite} runs nothing`);
  }
});

it("every unified Vitest project is selectable", () => {
  const repo = path.join(import.meta.dirname, "../..");
  const projects = (fixturesConfig.test?.projects ?? []).map((project) =>
    path.relative(repo, (project as { root: string }).root)
  );
  const args =
    typescriptLanes()
      .flatMap((lane) => lane.commands)
      .find((command) =>
        command.includes("scripts/ci/fixtures.vitest.config.ts")
      ) ?? [];
  assert.deepEqual(
    args.filter((_, index) => args[index - 1] === "--project"),
    projects
  );
});

it("full root test success removes only the duplicate Photos workspace lane", () =>
  Effect.gen(function* photosCoverage() {
    const all = fixtureLanes["photos-fixtures"];
    const standalone = yield* selectFixtureLanes("photos-fixtures");
    const afterRoot = yield* selectFixtureLanes("photos-fixtures", "", true);
    assert.deepEqual(standalone, all);
    assert.deepEqual(afterRoot, all.slice(1));
  }).pipe(Effect.runPromise));

it("full root test success keeps nonduplicate TypeScript projects and lanes", () => {
  const full = typescriptLanes();
  const afterRoot = typescriptLanes(undefined, true);
  assert.deepEqual(
    afterRoot.find((lane) => lane.name === "Vitest fixture projects")?.commands,
    [
      [
        "node_modules/.bin/vitest",
        "run",
        "--config",
        "scripts/ci/fixtures.vitest.config.ts",
        "--project",
        "deploy/policies",
        "--project",
        "deploy/tailscale",
      ],
    ]
  );
  const changedLanes = new Set([
    "Postgres ops fixture tests",
    "Shared resource guard and skills build",
    "Vitest fixture projects",
  ]);
  const native = (lanes: typeof full) =>
    lanes.filter((lane) => !changedLanes.has(lane.name));
  assert.deepEqual(native(afterRoot), native(full));
  assert.deepEqual(typescriptLanes(new Set(rootTestFixtureProjects), true), []);
});

it("only a successful scoped apps-iac run skips the duplicate fixture project", () =>
  Effect.forEach(
    [
      '["tools/apps-iac","tools/new-job"]',
      '["tools/new-job"]',
      "[]",
      "",
      undefined,
    ],
    (passedWorkspaces) =>
      Effect.gen(function* checkProjects() {
        const lanes = yield* selectFixtureLanes(
          "typescript-fixtures",
          "deploy/policies,tools/apps-iac,tools/new-job",
          false,
          passedWorkspaces
        );
        const args = lanes.flatMap((lane) => lane.commands).flat();
        assert.deepEqual(
          args.filter((_, index) => args[index - 1] === "--project"),
          passedWorkspaces === '["tools/apps-iac","tools/new-job"]'
            ? ["deploy/policies", "tools/new-job"]
            : ["deploy/policies", "tools/apps-iac", "tools/new-job"]
        );
      })
  ).pipe(Effect.runPromise));

it("root test success skips the resource guard, not the skills build or other Postgres ops fixtures", () => {
  assert.deepEqual(
    commandsFor("apps/shared", "tools/skills", "tools/postgres-ops"),
    [
      "node_modules/.bin/vitest run --project shared apps/shared/tests/work-resource-guard.test.ts",
      "npm --prefix tools/skills run build",
      "npm --prefix tools/postgres-ops test",
    ]
  );
  assert.deepEqual(
    typescriptLanes(new Set<FixtureSuite>(["apps/shared"]), true),
    []
  );
  const afterRoot = typescriptLanes(
    new Set<FixtureSuite>([
      "apps/shared",
      "tools/skills",
      "tools/postgres-ops",
    ]),
    true
  );
  assert.deepEqual(
    afterRoot.flatMap((lane) =>
      lane.commands.map((command) => command.join(" "))
    ),
    [
      "npm --prefix tools/skills run build",
      "npm --prefix tools/postgres-ops test -- --exclude src/pitr-drill.test.ts",
    ]
  );
});

const repo = path.join(import.meta.dirname, "../..");
const exec = promisify(execFile);
const listTestFiles = (cwd: string, ...args: string[]) =>
  exec(
    process.execPath,
    [
      path.join(repo, "node_modules/vitest/vitest.mjs"),
      "list",
      "--filesOnly",
      ...args,
    ],
    { cwd }
  ).then(({ stdout }) =>
    stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const file = line.startsWith("[")
          ? line.slice(line.indexOf("] ") + 2)
          : line;
        return path.relative(repo, path.resolve(cwd, file));
      })
  );

it("scoped workspace and fixture Vitest select the same apps-iac files", () =>
  Promise.all([
    listTestFiles(repo, "--no-isolate", "--project", "@homelab/apps-iac"),
    listTestFiles(
      repo,
      "--config",
      "scripts/ci/fixtures.vitest.config.ts",
      "--project",
      "tools/apps-iac"
    ),
  ]).then(([scoped, fixtures]) => {
    assert.ok(scoped.length > 0);
    assert.deepEqual(scoped.toSorted(), fixtures.toSorted());
  }));

it(
  "root npm test covers every Photos and TypeScript fixture it replaces",
  () =>
    Promise.all([
      readFile(path.join(repo, "package.json"), "utf-8"),
      readFile(path.join(repo, "tools/t3code/package.json"), "utf-8"),
      listTestFiles(repo, "--no-isolate"),
      listTestFiles(path.join(repo, "tools/t3code"), "tests"),
      listTestFiles(
        repo,
        "--config",
        "scripts/ci/fixtures.vitest.config.ts",
        ...[...rootTestFixtureProjects].flatMap((project) => [
          "--project",
          project,
        ])
      ),
    ]).then(
      ([manifest, t3codeManifest, rootFiles, t3codeFiles, fixtureFiles]) => {
        assert.match(
          manifest,
          /"test": "[^"]*npm test -w apps\/photos(?: |")[^\n]* && vitest run --no-isolate"/u
        );
        assert.match(manifest, /npm test -w apps\/photos -w tools\/t3code &&/u);
        assert.match(t3codeManifest, /"test": "vitest run tests"/u);
        assert.ok(t3codeFiles.length > 0);
        assert.ok(fixtureFiles.length > 0);
        const rootInventory = new Set([...rootFiles, ...t3codeFiles]);
        assert.deepEqual(
          fixtureFiles.filter((file) => !rootInventory.has(file)),
          []
        );
        assert.ok(
          rootFiles.includes("apps/shared/tests/work-resource-guard.test.ts")
        );
        assert.ok(
          rootFiles.includes("tools/postgres-ops/src/pitr-drill.test.ts")
        );
      }
    ),
  15_000
);

it("an empty or full suite selection runs everything", () =>
  Effect.forEach([undefined, "", "all"], (selection) =>
    parseSuiteSelection(selection).pipe(
      Effect.map((selected) =>
        assert.deepEqual([...selected], [...typescriptFixtureSuites])
      )
    )
  ).pipe(Effect.runPromise));

it("unknown fixture suites are rejected", () =>
  assert.rejects(
    parseSuiteSelection("tools/t3code,tools/nope").pipe(Effect.runPromise),
    /Unknown TypeScript fixture suite/u
  ));
