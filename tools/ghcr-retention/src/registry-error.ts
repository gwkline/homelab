/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Data, Schema } from "effect";

// The GHCR registry is a separate anonymous boundary from the GitHub API: it
// mints a pull token and reads image manifests. Its failures are their own
// kind so the run can say whether the token, the network or the manifest was
// the problem without inventing a status.
export const RegistryErrorKind = Schema.Literals([
  "auth",
  "decode",
  "http",
  "network",
]);
export type RegistryErrorKind = typeof RegistryErrorKind.Type;

export class RegistryError extends Data.TaggedError("RegistryError")<{
  readonly kind: RegistryErrorKind;
  readonly message: string;
}> {}

export const registryError = (
  kind: RegistryErrorKind,
  message: string
): RegistryError => new RegistryError({ kind, message });
