/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// The environment is the only boundary here that can stop the tool before it
// has a result: a value that is present but not a positive timeout or a real
// port is an invalid configuration, not something to clamp into range.
export const EgressConfigErrorKind = Schema.Literals(["invalid"]);
export type EgressConfigErrorKind = typeof EgressConfigErrorKind.Type;

export class EgressConfigError extends Data.TaggedError("EgressConfigError")<{
  readonly kind: EgressConfigErrorKind;
  readonly message: string;
}> {}

export const egressConfigError = (
  kind: EgressConfigErrorKind,
  message: string
): EgressConfigError => new EgressConfigError({ kind, message });
