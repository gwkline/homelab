import { Data, Schema } from "effect";

// The failures the dev-tools boundary can surface. They stay distinct
// because callers react differently: config means the API endpoint was not
// resolvable, network means it was never reached, not-found is a missing
// object the catalogue can degrade around, http is a refusal or server
// error, and decode means the answer broke the API contract.
export const DevToolsErrorKind = Schema.Literals([
  "config",
  "decode",
  "http",
  "network",
  "not-found",
]);
export type DevToolsErrorKind = typeof DevToolsErrorKind.Type;

// Messages carry fixed strings and status codes only: never response bodies,
// tokens, or URLs with query strings.
export class DevToolsError extends Data.TaggedError("DevToolsError")<{
  readonly kind: DevToolsErrorKind;
  readonly message: string;
  readonly status: number;
}> {}

export const devToolsError = (
  kind: DevToolsErrorKind,
  message: string,
  status = 0
): DevToolsError => new DevToolsError({ kind, message, status });
