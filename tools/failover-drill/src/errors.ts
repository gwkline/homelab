import { Data } from "effect";

export const invalidDataMessage =
  "command unavailable, timed out or returned invalid data";

export class DrillError extends Data.TaggedError("DrillError")<{
  readonly message: string;
  readonly kind?: "api-unreachable";
}> {}
