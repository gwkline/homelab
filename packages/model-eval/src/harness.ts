import { Cause, Duration, Effect, Exit, Fiber, Option } from "effect";

import type { EvalCase, EvalSuite } from "./cases.ts";
import { ModelAdapter } from "./contract.ts";
import type { ModelAdapterService } from "./contract.ts";
import type { EvalCaseResult, EvalReport } from "./report.ts";

const runCase = (adapter: ModelAdapterService, testCase: EvalCase) =>
  Effect.gen(function* () {
    const request = Effect.suspend(() => adapter.generate(testCase.request));
    if (testCase.cancelAfterMs === undefined) {
      return yield* Effect.exit(request);
    }
    const fiber = yield* Effect.forkChild(request);
    yield* Effect.sleep(testCase.cancelAfterMs);
    yield* Fiber.interrupt(fiber);
    return yield* Fiber.await(fiber);
  });

const evaluateCase = (
  adapter: ModelAdapterService,
  testCase: EvalCase
): Effect.Effect<EvalCaseResult> =>
  Effect.gen(function* () {
    const [duration, exit] = yield* Effect.timed(runCase(adapter, testCase));
    const base = {
      caseId: testCase.caseId,
      durationMs: Duration.toMillis(duration),
    };
    const { expect } = testCase;
    if (Exit.isSuccess(exit)) {
      const passed =
        "result" in expect &&
        exit.value.text === expect.result.text &&
        exit.value.finishReason === expect.result.finishReason;
      return {
        ...base,
        detail: passed ? "matched" : "unexpected-result",
        errorKind: null,
        passed,
      };
    }
    const errorKind = Cause.hasInterruptsOnly(exit.cause)
      ? "cancelled"
      : Option.getOrNull(
          Option.map(Cause.findErrorOption(exit.cause), (error) => error.kind)
        );
    const passed = "errorKind" in expect && expect.errorKind === errorKind;
    const failureDetail =
      errorKind === null ? "adapter-defect" : "unexpected-error";
    return {
      ...base,
      detail: passed ? "matched" : failureDetail,
      errorKind,
      passed,
    };
  });

export const runEvalSuite = (
  suite: EvalSuite
): Effect.Effect<EvalReport, never, ModelAdapter> =>
  Effect.gen(function* () {
    const adapter = yield* ModelAdapter;
    const [duration, cases] = yield* Effect.timed(
      Effect.forEach(suite.cases, (testCase) => evaluateCase(adapter, testCase))
    );
    const passed = cases.filter((result) => result.passed).length;
    const { adapterId, adapterVersion, modelId, modelVersion, provider } =
      adapter.identity;
    return {
      cases,
      durationMs: Duration.toMillis(duration),
      failed: cases.length - passed,
      passed,
      provenance: {
        adapterId,
        adapterVersion,
        modelId,
        modelVersion,
        provider,
      },
      suiteId: suite.suiteId,
      suiteVersion: suite.suiteVersion,
      total: cases.length,
    };
  });
