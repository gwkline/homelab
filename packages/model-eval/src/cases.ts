import type { ModelRequest, ModelResult } from "./contract.ts";
import type { ModelAdapterErrorKind } from "./errors.ts";

type Expectation =
  | { readonly result: Pick<ModelResult, "text" | "finishReason"> }
  | { readonly errorKind: ModelAdapterErrorKind };

export interface EvalCase {
  readonly caseId: string;
  readonly request: ModelRequest;
  readonly expect: Expectation;
  readonly cancelAfterMs?: number;
}

export interface EvalSuite {
  readonly suiteId: string;
  readonly suiteVersion: string;
  readonly cases: readonly EvalCase[];
}

export const syntheticRequest = (content: string): ModelRequest => ({
  messages: [{ content, role: "user" }],
});

export const syntheticSuite = {
  cases: [
    {
      caseId: "completion",
      expect: { result: { finishReason: "stop", text: "cobalt-asteroid" } },
      request: syntheticRequest("synthetic: say cobalt"),
    },
    {
      caseId: "unsupported-streaming",
      expect: { errorKind: "unsupported-operation" },
      request: { ...syntheticRequest("synthetic: do not send"), stream: true },
    },
    {
      caseId: "timeout",
      expect: { errorKind: "timeout" },
      request: { ...syntheticRequest("synthetic: delay"), timeoutMs: 250 },
    },
    {
      caseId: "malformed-response",
      expect: { errorKind: "malformed-response" },
      request: syntheticRequest("synthetic: malformed"),
    },
    {
      cancelAfterMs: 250,
      caseId: "cancellation",
      expect: { errorKind: "cancelled" },
      request: syntheticRequest("synthetic: delay"),
    },
    {
      caseId: "input-limit",
      expect: { errorKind: "invalid-request" },
      request: syntheticRequest("é".repeat(12_000)),
    },
    {
      caseId: "output-limit",
      expect: { errorKind: "response-too-large" },
      request: syntheticRequest("synthetic: oversized"),
    },
  ],
  suiteId: "synthetic-model-adapter",
  suiteVersion: "1",
} satisfies EvalSuite;
