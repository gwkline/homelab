import { Data, Runtime } from "effect";

export class ReportError extends Data.TaggedError("ReportError")<{
  readonly message: string;
  readonly status?: number;
}> {
  override get [Runtime.errorExitCode]() {
    return this.status ?? 1;
  }
}
