import { Data } from "effect";

export class ImmichFailure extends Data.TaggedError("ImmichFailure")<{
  readonly state: "not-found" | "rejected" | "unreachable";
}> {}
