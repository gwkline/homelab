import { Data } from "effect";

type ErrorFields = Record<never, never>;

export const ScopeViolationError = Data.TaggedError(
  "ScopeViolationError"
)<ErrorFields>;
export const WrongOwnerError = Data.TaggedError("WrongOwnerError")<ErrorFields>;
export const DuplicateInputError = Data.TaggedError(
  "DuplicateInputError"
)<ErrorFields>;
export const CurrencyMismatchError = Data.TaggedError(
  "CurrencyMismatchError"
)<ErrorFields>;
export const ItemNotFoundError = Data.TaggedError(
  "ItemNotFoundError"
)<ErrorFields>;
export const ItemClosedError = Data.TaggedError("ItemClosedError")<ErrorFields>;
export const MissingEvidenceError = Data.TaggedError(
  "MissingEvidenceError"
)<ErrorFields>;
export const InvalidDateError = Data.TaggedError(
  "InvalidDateError"
)<ErrorFields>;
export const InvalidAmountError = Data.TaggedError(
  "InvalidAmountError"
)<ErrorFields>;
export const InvalidInputError = Data.TaggedError(
  "InvalidInputError"
)<ErrorFields>;
export const WrongItemKindError = Data.TaggedError(
  "WrongItemKindError"
)<ErrorFields>;
export const TrackerStorageError = Data.TaggedError(
  "TrackerStorageError"
)<ErrorFields>;
export type TrackerStorageError = InstanceType<typeof TrackerStorageError>;
