import { Data, Schema } from "effect";

export const ModelAdapterErrorKind = Schema.Literals([
  "policy-denied",
  "unsupported-operation",
  "invalid-request",
  "timeout",
  "cancelled",
  "network",
  "http",
  "malformed-response",
  "response-too-large",
]);
export type ModelAdapterErrorKind = typeof ModelAdapterErrorKind.Type;

const messages: Record<ModelAdapterErrorKind, string> = {
  cancelled: "Model request was cancelled",
  http: "Model endpoint returned a non-success status",
  "invalid-request": "Model request is invalid or exceeds the input limit",
  "malformed-response": "Model endpoint returned an invalid response",
  network: "Model endpoint is unavailable",
  "policy-denied": "Model endpoint denied by loopback policy",
  "response-too-large": "Model response exceeds the output limit",
  timeout: "Model request timed out",
  "unsupported-operation":
    "Model adapter does not support the requested operation",
};

export class ModelAdapterError extends Data.TaggedError("ModelAdapterError")<{
  readonly kind: ModelAdapterErrorKind;
  readonly message: string;
  readonly status: number;
}> {}

export const modelAdapterError = (
  kind: ModelAdapterErrorKind,
  status = 0
): ModelAdapterError =>
  new ModelAdapterError({ kind, message: messages[kind], status });
