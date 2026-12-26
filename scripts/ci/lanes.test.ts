import assert from "node:assert/strict";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Console, Effect } from "effect";

import fixturesConfig from "./fixtures.vitest.config.ts";
import {
  parseSuiteSelection,
  runFixtureLanes,
  runLanes,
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
