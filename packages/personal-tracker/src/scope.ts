import { Effect } from "effect";

import { ScopeViolationError, WrongOwnerError } from "./errors.ts";

export interface PersonalScope {
  readonly owner: string;
  readonly source: "manual" | "approved_personal";
  readonly sourceId?: string;
}

export const assertPersonalScope = Effect.fnUntraced(function* (
  expectedOwner: string,
  scope?: PersonalScope,
  approvedSourceIds: ReadonlySet<string> = new Set()
) {
  if (
    !expectedOwner.trim() ||
    typeof scope?.owner !== "string" ||
    !scope.owner.trim()
  ) {
    return yield* new ScopeViolationError();
  }
  if (scope.owner !== expectedOwner) {
    return yield* new WrongOwnerError();
  }
  if (scope.source === "manual" && scope.sourceId === undefined) {
    return;
  }
  if (
    scope.source === "approved_personal" &&
    typeof scope.sourceId === "string" &&
    scope.sourceId.trim() &&
    approvedSourceIds.has(scope.sourceId)
  ) {
    return;
  }
  return yield* new ScopeViolationError();
});
