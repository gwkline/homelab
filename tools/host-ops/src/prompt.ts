import { closeSync, openSync } from "node:fs";
import { ReadStream } from "node:tty";

import { Context, Effect, Layer } from "effect";

import type { HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

export interface SecretPromptShape {
  readonly readSecret: (prompt: string) => Effect.Effect<string, HostOpsError>;
}

export class SecretPrompt extends Context.Service<
  SecretPrompt,
  SecretPromptShape
>()("homelab/HostOps/SecretPrompt") {}

const readLineFromTtyHidden = (
  prompt: string
): Effect.Effect<string, HostOpsError> =>
  Effect.callback<string, HostOpsError>((resume) => {
    let fd: number;
    let ttyStream: ReadStream;
    let wasRaw = false;
    try {
      fd = openSync("/dev/tty", "r+");
      ttyStream = new ReadStream(fd);
      wasRaw = ttyStream.isRaw;
      process.stderr.write(prompt);
      ttyStream.setRawMode(true);
    } catch (error) {
      resume(
        Effect.fail(
          hostOpsError("io", `failed reading secret from tty: ${String(error)}`)
        )
      );
      return;
    }

    const bytes: number[] = [];
    let settled = false;

    const cleanup = (): void => {
      ttyStream.off("data", onData);
      ttyStream.off("end", onEnd);
      ttyStream.off("error", onError);
      try {
        ttyStream.setRawMode(wasRaw);
      } catch {
        // Ignore tty restore errors on teardown.
      }
      ttyStream.destroy();
      try {
        closeSync(fd);
      } catch {
        // Ignore already-closed fd.
      }
    };

    const finish = (outcome: Effect.Effect<string, HostOpsError>): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resume(outcome);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      for (const b of buf) {
        if (b === 3) {
          process.stderr.write("\n");
          finish(
            Effect.fail(
              hostOpsError("io", "failed reading secret from tty: interrupted")
            )
          );
          return;
        }
        if (b === 10 || b === 13) {
          process.stderr.write("\n");
          finish(Effect.succeed(Buffer.from(bytes).toString("utf-8")));
          return;
        }
        if (b === 127 || b === 8) {
          bytes.pop();
          continue;
        }
        bytes.push(b);
      }
    };

    const onEnd = (): void => {
      finish(Effect.succeed(Buffer.from(bytes).toString("utf-8")));
    };

    const onError = (err: Error): void => {
      finish(
        Effect.fail(
          hostOpsError("io", `failed reading secret from tty: ${err.message}`)
        )
      );
    };

    ttyStream.on("data", onData);
    ttyStream.on("end", onEnd);
    ttyStream.on("error", onError);
    ttyStream.resume();

    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        cleanup();
      }
    });
  });

const readStdinAll = (): Effect.Effect<string, HostOpsError> =>
  Effect.callback<string, HostOpsError>((resume) => {
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer | string): void => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    };
    const onEnd = (): void => {
      cleanup();
      resume(Effect.succeed(Buffer.concat(chunks).toString("utf-8")));
    };
    const onError = (err: Error): void => {
      cleanup();
      resume(
        Effect.fail(hostOpsError("io", `failed reading stdin: ${err.message}`))
      );
    };
    const cleanup = (): void => {
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("error", onError);
    };
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
    process.stdin.resume();
    return Effect.sync(cleanup);
  });

export const SecretPromptLive: Layer.Layer<SecretPrompt> = Layer.succeed(
  SecretPrompt
)(
  SecretPrompt.of({
    readSecret: (prompt) =>
      process.stdin.isTTY
        ? readLineFromTtyHidden(prompt)
        : readStdinAll().pipe(
            Effect.map((text) => text.replace(/[\r\n]+$/u, ""))
          ),
  })
);
