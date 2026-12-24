import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Process } from "@homelab/process/process";
import { Effect, FileSystem, Layer } from "effect";

import { runExecutorAuthSecret } from "../src/executor-auth-secret.ts";

const result = (exitCode: number) => ({
  command: "kubectl" as const,
  exitCode,
  stderr: "",
  stdout: "",
});

const checkCreation = (
  args: readonly string[],
  namespace: string,
  exitCode: number
) =>
  Effect.gen(function* () {
    const script = makeProcessScript();
    script.results.push(result(1), result(exitCode));
    const fs = yield* FileSystem.FileSystem;
    const fake = yield* Process.pipe(Effect.provide(makeProcessFake(script)));
    let tmp: string | undefined;
    const proc = Process.of({
      run: (spec) =>
        Effect.gen(function* () {
          if (spec.args[0] === "create") {
            const apiFile = spec.args[6]?.replace("--from-file=api-key=", "");
            const encryptionFile = spec.args[7]?.replace(
              "--from-file=encryption-key=",
              ""
            );
            if (!apiFile || !encryptionFile) {
              throw new Error("expected both key-file arguments");
            }
            tmp = path.dirname(apiFile);
            expect(spec.args).toEqual([
              "create",
              "secret",
              "generic",
              "executor-auth",
              "-n",
              namespace,
              `--from-file=api-key=${path.join(tmp, "api-key")}`,
              `--from-file=encryption-key=${path.join(tmp, "encryption-key")}`,
            ]);
            for (const [file, bytes] of [
              [apiFile, 48],
              [encryptionFile, 64],
            ] as const) {
              const content = yield* fs.readFileString(file).pipe(Effect.orDie);
              expect(content.length).toBe(bytes);
              expect(/^[a-f0-9]+$/u.test(content)).toBe(true);
            }
          }
          return yield* fake.run(spec);
        }),
    });
    const outcome = yield* runExecutorAuthSecret(args).pipe(
      Effect.provideService(Process, proc),
      Effect.result
    );
    expect(script.calls).toHaveLength(2);
    expect(script.calls[0]?.args).toEqual([
      "get",
      "secret",
      "executor-auth",
      "-n",
      namespace,
    ]);
    if (!tmp) {
      throw new Error("expected a temporary directory");
    }
    expect(yield* fs.exists(tmp)).toBe(false);
    return outcome;
  }).pipe(Effect.provide(NodeFileSystem.layer));

describe("executor-auth-secret", () => {
  it.effect(
    "refuses to regenerate an existing Secret and exits successfully",
    () =>
      Effect.gen(function* () {
        const script = makeProcessScript();
        script.results.push(result(0));
        const outcome = yield* runExecutorAuthSecret().pipe(
          Effect.provide(
            Layer.mergeAll(FileSystem.layerNoop({}), makeProcessFake(script))
          )
        );
        expect(script.calls).toEqual([
          {
            args: ["get", "secret", "executor-auth", "-n", "agents"],
            command: "kubectl",
          },
        ]);
        expect(outcome).toEqual({
          exitCode: 0,
          stderr: [
            "executor-auth already exists in agents - not regenerating",
            "(rotating the encryption key makes stored credentials undecryptable)",
          ],
          stdout: [],
        });
      })
  );

  it.effect("creates the keys with exact lengths and cleans up", () =>
    Effect.gen(function* () {
      const outcome = yield* checkCreation(
        ["--namespace", "sandbox"],
        "sandbox",
        0
      );
      expect(outcome._tag).toBe("Success");
    })
  );

  it.effect(
    "cleans up if kubectl create refuses and accepts a positional namespace",
    () =>
      Effect.gen(function* () {
        const outcome = yield* checkCreation(["sandbox"], "sandbox", 1);
        expect(outcome._tag).toBe("Failure");
      })
  );

  it.effect("rejects an incomplete namespace flag without kubectl", () =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      const error = yield* runExecutorAuthSecret(["--namespace"]).pipe(
        Effect.provide(
          Layer.mergeAll(FileSystem.layerNoop({}), makeProcessFake(script))
        ),
        Effect.flip
      );
      expect(error.kind).toBe("usage");
      expect(script.calls).toEqual([]);
    })
  );
});
