/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// Every way the installer can stop before it has written a status. Content
// refusals are not here: the fixture installs a bad skill by recording the
// refusal in status.json under the pod degradation contract, so they belong
// to the outcome, not to a typed failure.
export const PersonalSkillsErrorKind = Schema.Literals([
  "config",
  "decode",
  "manifest",
  "io",
  "fetch",
  "status",
]);
export type PersonalSkillsErrorKind = typeof PersonalSkillsErrorKind.Type;

// Messages name a path, a ref or an adapter, never a token: the token only
// ever reaches the askpass helper through a file.
export class PersonalSkillsError extends Data.TaggedError(
  "PersonalSkillsError"
)<{
  readonly kind: PersonalSkillsErrorKind;
  readonly message: string;
}> {}

export const personalSkillsError = (
  kind: PersonalSkillsErrorKind,
  message: string
): PersonalSkillsError => new PersonalSkillsError({ kind, message });
