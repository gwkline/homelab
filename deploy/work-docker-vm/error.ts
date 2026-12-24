import { Data } from "effect";

export class HostError extends Data.TaggedError("HostError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export const hostError = (message: string, cause?: unknown) =>
  new HostError({ cause, message });
