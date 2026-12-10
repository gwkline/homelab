/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// Every way the sync can stop. The kinds stay distinct because the caller's
// status file and logs name the stage that failed: a fetch failure is a
// credential or network problem, a verify failure is a pin mismatch, and a
// stage failure is the allowlist or the content scan.
export const SkillsErrorKind = Schema.Literals([
  "config",
  "auth",
  "fetch",
  "verify",
  "stage",
  "swap",
  "status",
  "io",
  "decode",
]);
export type SkillsErrorKind = typeof SkillsErrorKind.Type;

// Messages carry paths, refs and the command's own stderr, never a token:
// the token only ever reaches the askpass helper through its file.
export class SkillsError extends Data.TaggedError("SkillsError")<{
  readonly kind: SkillsErrorKind;
  readonly message: string;
}> {}

export const skillsError = (
  kind: SkillsErrorKind,
  message: string
): SkillsError => new SkillsError({ kind, message });
