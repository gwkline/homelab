import { spawnSync } from "node:child_process";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import {
  checkCiGates,
  jobTimeoutProblems,
  lintScriptProblems,
  lockedBunProblems,
  packageManagerProblems,
  parseWorkflow,
  workflowProblems,
} from "./ci-gates.ts";

it.live(
  "the repository workflows satisfy the gate and its regression fixtures",
  () =>
    checkCiGates(new URL("../..", import.meta.url).pathname).pipe(
      Effect.provide(NodeServices.layer),
      Effect.tap((problems) =>
        Effect.sync(() => expect(problems).toStrictEqual([]))
      ),
      Effect.asVoid
    )
);

it("an empty jobs map reports missing required gates", () => {
  const problems = workflowProblems({}, []);
  expect(problems).toContain(
    "missing required step: Lint, format, typecheck, and verify"
  );
  expect(problems).toContain("ci must depend on tests");
});

it.live(
  "the tests step passes only successful scoped runs to TypeScript fixtures and propagates failures",
  () =>
    Effect.gen(function* testFixtureDispatch() {
      const fs = yield* FileSystem.FileSystem;
      const path = new URL("../../.github/workflows/ci.yaml", import.meta.url)
        .pathname;
      const workflow = yield* parseWorkflow(
        path,
        yield* fs.readFileString(path)
      );
      const run = workflow.jobs?.tests?.steps?.find(
        (step) => step.name === "Unit tests (including Console)"
      )?.run;
      expect(run).toBeDefined();
      const fakeCommands = [
        "npm() { return 0; }",
        "node() {",
        '  if [[ "$1" == scripts/ci/ci-workspaces.ts ]]; then return "$WORKSPACE_STATUS"; fi',
        '  printf "%s|%s\\n" "$CI_ROOT_TESTS_PASSED" "$CI_PASSED_WORKSPACES"',
        '  return "$FIXTURE_STATUS"',
        "}",
      ].join("\n");
      for (const [
        selection,
        workspaceStatus,
        fixtureStatus,
        expected,
        exit,
      ] of [
        ['["tools/apps-iac"]', 0, 0, '0|["tools/apps-iac"]', 0],
        ['["tools/new-job"]', 0, 0, '0|["tools/new-job"]', 0],
        ["all", 0, 0, "1|", 0],
        ['["tools/apps-iac"]', 7, 0, "0|", 7],
        ['["tools/apps-iac"]', 0, 8, '0|["tools/apps-iac"]', 8],
      ] as const) {
        const child = spawnSync(
          "bash",
          ["-e", "-c", `${fakeCommands}\n${run}`],
          {
            encoding: "utf-8",
            env: {
              ...process.env,
              CI_PHOTOS: "false",
              CI_TYPESCRIPT_FIXTURES: "true",
              CI_WORKSPACES: selection,
              FIXTURE_STATUS: String(fixtureStatus),
              WORKSPACE_STATUS: String(workspaceStatus),
            },
          }
        );
        expect(child.stdout).toBe(`${expected}\n`);
        expect(child.status).toBe(exit);
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

it("the package manager must be an exactly pinned Bun that CI installs", () => {
  expect(
    packageManagerProblems({ packageManager: "bun@1.5.0" }, "1.5.0")
  ).toStrictEqual([]);
  for (const packageManager of [undefined, "bun@latest", "npm@10.8.3"]) {
    expect(packageManagerProblems({ packageManager }, "1.5.0")).toHaveLength(1);
  }
  expect(
    packageManagerProblems({ packageManager: "bun@1.5.0" }, "1.5.1")
  ).toHaveLength(1);
});

it("the Bun CLI lockfile must lock the pinned version", () => {
  expect(lockedBunProblems("1.5.0", "1.5.0")).toStrictEqual([]);
  expect(lockedBunProblems("1.5.0", "1.5.1")).toHaveLength(1);
});

it("the lint script must keep the anti-slop gate", () => {
  for (const lint of [
    "oxlint . && node scripts/ci/ts-slop.ts && knip",
    "oxlint . && node scripts/ci/ts-slop.ts",
    "node scripts/ci/ts-slop.ts && knip",
  ]) {
    expect(lintScriptProblems(lint)).toStrictEqual([]);
  }
  for (const lint of [
    "oxlint . && knip",
    "oxlint . && node scripts/ci/ts-slop.ts || true",
    "oxlint . && node scripts/ci/ts-slop.ts && knip || true",
    "oxlint . && node scripts/ci/ts-slop.ts && knip; true",
  ]) {
    expect(lintScriptProblems(lint)).toHaveLength(1);
  }
});

it("no timeout problems are reported for an empty jobs map", () => {
  expect(jobTimeoutProblems("ci.yaml", { jobs: {} })).toStrictEqual([]);
});

it.live("every job must set an explicit bounded integer timeout", () =>
  Effect.gen(function* verifyJobTimeouts() {
    const file = ".github/workflows/e2e.yaml";
    const workflow = yield* parseWorkflow(
      file,
      `jobs:
  minimum: { timeout-minutes: 1 }
  maximum: { timeout-minutes: 60 }
  missing: {}
  zero: { timeout-minutes: 0 }
  negative: { timeout-minutes: -1 }
  fractional: { timeout-minutes: 1.5 }
  too-long: { timeout-minutes: 61 }
  quoted: { timeout-minutes: "15" }
  expression: { timeout-minutes: "\${{ matrix.timeout }}" }
  unset: { timeout-minutes: null }`
    );
    expect(jobTimeoutProblems(file, workflow)).toStrictEqual(
      [
        "missing",
        "zero",
        "negative",
        "fractional",
        "too-long",
        "quoted",
        "expression",
        "unset",
      ].map(
        (job) =>
          `${file}: ${job} must set timeout-minutes to an integer from 1 to 60`
      )
    );
  })
);

it.live("workflow parsing rejects invalid YAML", () =>
  Effect.gen(function* verifyInvalidYaml() {
    expect(
      yield* Effect.flip(parseWorkflow("ci.yaml", "jobs: ["))
    ).toHaveProperty(
      "message",
      expect.stringMatching(/cannot parse ci\.yaml/u)
    );
  })
);

it.live(
  "workflow parsing preserves both dependency forms without matching partial job names",
  () =>
    parseWorkflow(
      "ci.yaml",
      "jobs: { image: { needs: changes }, ci: { needs: tests-extra }, publish: { needs: [changes, image] } }"
    ).pipe(
      Effect.tap((workflow) =>
        Effect.sync(() => {
          expect(workflow.jobs?.image?.needs).toBe("changes");
          expect(workflow.jobs?.publish?.needs).toStrictEqual([
            "changes",
            "image",
          ]);
          expect(workflowProblems(workflow, [])).toContain(
            "ci must depend on tests"
          );
        })
      ),
      Effect.asVoid
    )
);

it.live("workflow parsing rejects invalid job shapes", () =>
  Effect.gen(function* verifyInvalidJobs() {
    expect(
      yield* Effect.flip(
        parseWorkflow("ci.yaml", "jobs: { check: { steps: bad } }")
      )
    ).toHaveProperty("message", expect.stringMatching(/steps/u));
  })
);
