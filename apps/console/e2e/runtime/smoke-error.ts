import { Data, Runtime } from "effect";

export class SmokeError extends Data.TaggedError("ConsoleRuntimeSmokeError")<{
  readonly message: string;
  readonly status?: number;
}> {
  override readonly [Runtime.errorReported] = false;

  override get [Runtime.errorExitCode]() {
    return this.status ?? 1;
  }
}

export const fail = (message: string) =>
  new SmokeError({ message: `FAIL: ${message}` });
