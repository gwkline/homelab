import { Data, Schema } from "effect";

// Every way a child process can fail to produce a usable result. The kinds
// stay distinct because callers act on them differently: a timeout is
// retryable, a missing binary is a deployment fault, a secret in argv is a
// caller bug that must never reach the operating system, and a non-zero exit
// is a command answer rather than a transport fault.
export const ProcessErrorKind = Schema.Literals([
  "config",
  "secret",
  "spawn",
  "io",
  "timeout",
  "output",
  "signal",
  "exit",
  "decode",
]);
export type ProcessErrorKind = typeof ProcessErrorKind.Type;

// Messages carry fixed strings, a command name and the secret's variable
// name, never argv, environment values or captured output: those are the
// places a credential would be. The kind is the machine-readable answer.
export class ProcessError extends Data.TaggedError("ProcessError")<{
  readonly kind: ProcessErrorKind;
  readonly message: string;
}> {}

export const processError = (
  kind: ProcessErrorKind,
  message: string
): ProcessError => new ProcessError({ kind, message });
