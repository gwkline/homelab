import { Schema } from "effect";

// How the console learned who is calling. The cluster authenticates a
// caller in exactly these ways, so the field is a closed set every side can
// branch on instead of parsing a free-form string.
export const CallerAuthMethod = Schema.Literals([
  "bearer-token",
  "tailnet-login",
]);
export type CallerAuthMethod = typeof CallerAuthMethod.Type;

// The name rides Kubernetes labels (a factory Job records it as
// requested-by), so it must be a valid label value: at most 63 characters,
// alphanumeric at both ends, and only '-', '_' and '.' between. The empty
// string is a valid label value but not an identity, so it is excluded.
const CallerName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/u)
);

// Who performed a mutating action and how they proved it. Both the server
// that admits the call and the record it writes share this one shape.
export const Caller = Schema.Struct({
  authMethod: CallerAuthMethod,
  name: CallerName,
});
export type Caller = typeof Caller.Type;
