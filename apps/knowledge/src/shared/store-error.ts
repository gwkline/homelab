import { Data } from "effect";

// The database-backed stores are unreachable or refused the query; the
// services answer 503. The message names the operation and the driver's
// reason, never a row or a credential.
export class StoreUnavailableError extends Data.TaggedError(
  "StoreUnavailableError"
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export const storeUnavailable = (message: string): StoreUnavailableError =>
  new StoreUnavailableError({ message });
