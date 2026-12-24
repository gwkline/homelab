import { Data, Schema } from "effect";

export const HostOpsErrorKind = Schema.Literals([
  "usage",
  "preflight",
  "process",
  "network",
  "integrity",
  "io",
  "validation",
  "check",
]);
export type HostOpsErrorKind = typeof HostOpsErrorKind.Type;

export class HostOpsError extends Data.TaggedError("HostOpsError")<{
  readonly kind: HostOpsErrorKind;
  readonly message: string;
}> {}

export const hostOpsError = (
  kind: HostOpsErrorKind,
  message: string
): HostOpsError => new HostOpsError({ kind, message });

export interface CliOutcome {
  readonly exitCode: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

export const exitCodeForError = (error: HostOpsError): number =>
  error.kind === "usage" ? 2 : 1;
