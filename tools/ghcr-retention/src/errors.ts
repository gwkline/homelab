/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// Every way the retention run can stop before it has a plan. The kinds stay
// distinct because the operator acts on them differently: a bad KEEP or a
// missing remote is configuration, a git exit means the checkout is not what
// the tool assumed, and a refused GitHub or registry call is an access
// problem rather than a bug.
export const RetentionErrorKind = Schema.Literals([
  "config",
  "decode",
  "git",
  "github",
  "registry",
]);
export type RetentionErrorKind = typeof RetentionErrorKind.Type;

// Messages name the operation, never a token, a request URL with a query
// string, a response body or a captured child's output: those are the places
// a credential or a private package name would be.
export class RetentionError extends Data.TaggedError("RetentionError")<{
  readonly kind: RetentionErrorKind;
  readonly message: string;
}> {}

export const retentionError = (
  kind: RetentionErrorKind,
  message: string
): RetentionError => new RetentionError({ kind, message });
