import { it } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { assert } from "vitest";

import { syntheticRequest, syntheticSuite } from "../src/cases.ts";
import { ModelAdapter } from "../src/contract.ts";
import { makeFakeAdapter } from "../src/fake.ts";
import { runEvalSuite } from "../src/harness.ts";
import { makeOpenAiLoopbackAdapter } from "../src/openai-loopback.ts";
import { EvalReport } from "../src/report.ts";
import { makeSyntheticFake } from "../src/synthetic-fixture.ts";
import { fixtureIdentity, httpFixture } from "./http-fixture.ts";

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(EvalReport));

it.live(
  "runs identical synthetic cases against the fake and loopback fixture without reporting payloads",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* httpFixture;
        const fake = makeSyntheticFake();
        const loopback = makeOpenAiLoopbackAdapter({
          baseUrl: fixture.origin,
          identity: fixtureIdentity,
        });
        for (const adapter of [fake, loopback]) {
          const report = yield* runEvalSuite(syntheticSuite).pipe(
            Effect.provideService(ModelAdapter, adapter)
          );
          assert.deepEqual(report.provenance, adapter.identity);
          assert.equal(report.suiteVersion, syntheticSuite.suiteVersion);
          assert.equal(report.total, syntheticSuite.cases.length);
          const json = yield* encodeReport(report);
          assert.equal(report.passed, report.total, json);
          assert.equal(report.failed, 0);
          assert.deepEqual(
            report.cases.map(({ caseId, errorKind }) => ({
              caseId,
              errorKind,
            })),
            syntheticSuite.cases.map(({ caseId, expect }) => ({
              caseId,
              errorKind: "errorKind" in expect ? expect.errorKind : null,
            }))
          );
          assert.notInclude(json, "synthetic:");
          assert.notInclude(json, "cobalt-asteroid");
          assert.notInclude(json, "é");
        }
        assert.lengthOf(fixture.posted, 5);
        assert.isTrue(
          fixture.posted.every(({ path }) => path === "/v1/chat/completions")
        );
        const closed = yield* Effect.sync(
          () => fixture.closedEarly.length
        ).pipe(
          Effect.repeat({
            until: (count) => count === 3,
            times: 25,
            schedule: Schedule.spaced(20),
          })
        );
        assert.equal(closed, 3);
      })
    )
);

it.live(
  "reports an empty suite and redacts unexpected results and adapter defects",
  () =>
    Effect.gen(function* () {
      const adapter = makeFakeAdapter({
        respond: () => ({ text: "private-completion", finishReason: "stop" }),
      });
      const empty = yield* runEvalSuite({ ...syntheticSuite, cases: [] }).pipe(
        Effect.provideService(ModelAdapter, adapter)
      );
      assert.deepEqual(
        [empty.total, empty.passed, empty.failed, empty.cases],
        [0, 0, 0, []]
      );
      const mismatched = yield* runEvalSuite({
        ...syntheticSuite,
        cases: [
          {
            caseId: "mismatch",
            request: syntheticRequest("private-prompt"),
            expect: { result: { text: "expected", finishReason: "stop" } },
          },
        ],
      }).pipe(Effect.provideService(ModelAdapter, adapter));
      const defect = yield* runEvalSuite({
        ...syntheticSuite,
        cases: syntheticSuite.cases.slice(0, 1),
      }).pipe(
        Effect.provideService(ModelAdapter, {
          ...adapter,
          generate: () => Effect.die("private-adapter-defect"),
        })
      );
      assert.equal(mismatched.cases[0]?.detail, "unexpected-result");
      assert.equal(defect.cases[0]?.detail, "adapter-defect");
      assert.equal(mismatched.failed, 1);
      assert.equal(defect.failed, 1);
      assert.notInclude(yield* encodeReport(mismatched), "private-");
      assert.notInclude(yield* encodeReport(defect), "private-");
    })
);
