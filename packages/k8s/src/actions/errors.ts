import { Data, Schema } from "effect";

// The failure kinds a mutating action can surface. They stay distinct
// because a caller reacts differently to each: `refused` is the API server
// rejecting the request itself (a dry-run that failed validation lands
// here), while `forbidden` is the identity not being allowed to act — the
// two must never collapse, or a dry-run problem would read as a permissions
// problem. `conflict` means the object changed underneath the caller,
// `server` and `transport` are transient, and `decode` means the answer
// broke its contract.
export const ActionErrorKind = Schema.Literals([
  "config",
  "conflict",
  "decode",
  "forbidden",
  "not-found",
  "refused",
  "server",
  "transport",
]);
export type ActionErrorKind = typeof ActionErrorKind.Type;

// Messages carry fixed strings and status codes only, never the request
// body or a response body: an action input may contain a secret.
export class ActionError extends Data.TaggedError("ActionError")<{
  readonly kind: ActionErrorKind;
  readonly message: string;
  readonly status: number;
}> {}

export const actionError = (
  kind: ActionErrorKind,
  message: string,
  status = 0
): ActionError => new ActionError({ kind, message, status });

// The one place an HTTP status becomes an action failure kind, shared by
// the live layer and the fake so both honour the same distinctions. A 400
// or 422 during a dry-run is a `refused`; 401/403 is the separate
// `forbidden` because no retry or dry-run can fix missing permission.
export const actionErrorForStatus = (
  status: number,
  action: string
): ActionError => {
  if (status === 401 || status === 403) {
    return actionError(
      "forbidden",
      `the API server refused permission while ${action}`,
      status
    );
  }
  if (status === 404) {
    return actionError(
      "not-found",
      `the API server found no such object while ${action}`,
      status
    );
  }
  if (status === 409) {
    return actionError(
      "conflict",
      `the API server reported a conflict while ${action}`,
      status
    );
  }
  if (status >= 500) {
    return actionError(
      "server",
      `the API server failed while ${action} (HTTP ${status})`,
      status
    );
  }
  return actionError(
    "refused",
    `the API server refused ${action} (HTTP ${status})`,
    status
  );
};
