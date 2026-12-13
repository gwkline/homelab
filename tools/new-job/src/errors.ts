/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// Every way the creator can stop. The kinds stay distinct because the caller
// acts on them differently: `usage` is the operator mistyping the command line
// and keeps the old script's exit code 2, `config` is a manifest the builder
// refused, and `apply` is the cluster refusing the manifest or being
// unreachable, which is an exit code 1 like the old script's failed kubectl.
export const NewJobErrorKind = Schema.Literals(["usage", "config", "apply"]);
export type NewJobErrorKind = typeof NewJobErrorKind.Type;

// Messages carry fixed strings and exit codes only, never the command text or
// a captured child's output: the command is untrusted input and may name a
// credential or a private repo.
export class NewJobError extends Data.TaggedError("NewJobError")<{
  readonly kind: NewJobErrorKind;
  readonly message: string;
}> {}

export const newJobError = (
  kind: NewJobErrorKind,
  message: string
): NewJobError => new NewJobError({ kind, message });
