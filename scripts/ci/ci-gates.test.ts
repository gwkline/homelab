import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { checkCiGates, parseWorkflow, workflowProblems } from "./ci-gates.ts";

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
  expect(problems).toContain("missing required step: Lint (including Console)");
  expect(problems).toContain("ci must depend on unit-tests");
});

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
      "jobs: { stage: { needs: changes }, ci: { needs: unit-tests-shard-2 }, build: { needs: [changes, stage] } }"
    ).pipe(
      Effect.tap((workflow) =>
        Effect.sync(() => {
          expect(workflow.jobs?.stage?.needs).toBe("changes");
          expect(workflow.jobs?.build?.needs).toStrictEqual([
            "changes",
            "stage",
          ]);
          expect(workflowProblems(workflow, [])).toContain(
            "ci must depend on unit-tests"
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
