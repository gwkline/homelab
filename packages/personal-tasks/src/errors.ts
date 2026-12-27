// The error tags are a single public service contract.
// oxlint-disable max-classes-per-file
import { Data } from "effect";

export class ScopeDeniedError extends Data.TaggedError("ScopeDeniedError") {}
export class TaskNotFoundError extends Data.TaggedError("TaskNotFoundError") {}
export class ClaimConflictError extends Data.TaggedError(
  "ClaimConflictError"
) {}
export class StaleRevisionError extends Data.TaggedError(
  "StaleRevisionError"
) {}
export class StaleClaimError extends Data.TaggedError("StaleClaimError") {}
export class MissingEvidenceError extends Data.TaggedError(
  "MissingEvidenceError"
) {}
export class UnconfirmedCommitmentError extends Data.TaggedError(
  "UnconfirmedCommitmentError"
) {}
export class RetryCapExceededError extends Data.TaggedError(
  "RetryCapExceededError"
) {}
export class UnknownCostError extends Data.TaggedError("UnknownCostError") {}
export class DisallowedAdapterError extends Data.TaggedError(
  "DisallowedAdapterError"
) {}
export class BudgetExceededError extends Data.TaggedError(
  "BudgetExceededError"
) {}
export class PersistenceError extends Data.TaggedError("PersistenceError") {}
export class InvalidTransitionError extends Data.TaggedError(
  "InvalidTransitionError"
) {}
export class InvalidTaskInputError extends Data.TaggedError(
  "InvalidTaskInputError"
) {}
