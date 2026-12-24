import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { checkCiGates, parseWorkflow, workflowProblems } from "./ci-gates.ts";

test("the repository workflows satisfy the gate and its regression fixtures", () =>
  Effect.runPromise(
    checkCiGates(new URL("../..", import.meta.url).pathname)
      .pipe(
        Effect.provide(NodeServices.layer),
        Effect.tap((problems) =>
          Effect.sync(() => assert.deepEqual(problems, []))
        )
      )
      .pipe(Effect.asVoid)
  ));

test("an empty jobs map reports missing required gates", () => {
  const problems = workflowProblems({}, []);
  assert.ok(
    problems.includes("missing required step: Lint (including Console)")
  );
  assert.ok(problems.includes("ci must depend on unit-tests"));
});

test("workflow parsing rejects invalid YAML", () =>
  assert.rejects(
    Effect.runPromise(parseWorkflow("ci.yaml", "jobs: [")),
    /cannot parse ci\.yaml/u
  ));

test("workflow parsing preserves both dependency forms without matching partial job names", () =>
  Effect.runPromise(
    parseWorkflow(
      "ci.yaml",
      "jobs: { stage: { needs: changes }, ci: { needs: unit-tests-shard-2 }, build: { needs: [changes, stage] } }"
    ).pipe(
      Effect.tap((workflow) =>
        Effect.sync(() => {
          assert.equal(workflow.jobs?.stage?.needs, "changes");
          assert.deepEqual(workflow.jobs?.build?.needs, ["changes", "stage"]);
          assert.ok(
            workflowProblems(workflow, []).includes(
              "ci must depend on unit-tests"
            )
          );
        })
      ),
      Effect.asVoid
    )
  ));

test("workflow parsing rejects invalid job shapes", () =>
  assert.rejects(
    Effect.runPromise(
      parseWorkflow("ci.yaml", "jobs: { check: { steps: bad } }")
    ),
    /steps/u
  ));
