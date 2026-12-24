import { randomBytes } from "node:crypto";
import path from "node:path";

import { Process } from "@homelab/process/process";
import { Effect, FileSystem } from "effect";

import type { CliOutcome, HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

const name = "executor-auth";
const usage =
  "usage: executor-auth-secret [<namespace> | --namespace <namespace>]";

const namespaceFrom = (args: readonly string[]) => {
  if (args.length === 0) {
    return "agents";
  }
  const takesFlag = args[0] === "--namespace";
  if (args.length !== (takesFlag ? 2 : 1)) {
    return null;
  }
  const namespace = args[takesFlag ? 1 : 0];
  return namespace && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(namespace)
    ? namespace
    : null;
};

export const runExecutorAuthSecret = Effect.fnUntraced(function* (
  args: readonly string[] = []
): Effect.fn.Return<CliOutcome, HostOpsError, Process | FileSystem.FileSystem> {
  const namespace = namespaceFrom(args);
  if (namespace === null) {
    return yield* hostOpsError("usage", usage);
  }
  const proc = yield* Process;
  const existing = yield* proc
    .run({
      args: ["get", "secret", name, "-n", namespace],
      command: "kubectl",
    })
    .pipe(
      Effect.mapError(() =>
        hostOpsError("process", "kubectl get secret failed")
      )
    );
  if (existing.exitCode === 0) {
    return {
      exitCode: 0,
      stderr: [
        `${name} already exists in ${namespace} - not regenerating`,
        "(rotating the encryption key makes stored credentials undecryptable)",
      ],
      stdout: [],
    };
  }

  const fs = yield* FileSystem.FileSystem;
  yield* Effect.scoped(
    Effect.gen(function* () {
      const tmp = yield* fs
        .makeTempDirectoryScoped({ prefix: "executor-auth-" })
        .pipe(
          Effect.mapError(() =>
            hostOpsError("io", "failed to create temporary directory")
          )
        );
      const keys = [
        { bytes: 24, key: "api-key" },
        { bytes: 32, key: "encryption-key" },
      ];
      const files: string[] = [];
      for (const { bytes, key } of keys) {
        const file = path.join(tmp, key);
        const value = yield* Effect.try({
          catch: () =>
            hostOpsError("io", "failed to generate executor key material"),
          try: () => randomBytes(bytes).toString("hex"),
        });
        yield* fs
          .writeFileString(file, value, { mode: 0o600 })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed to write temporary key file")
            )
          );
        files.push(`--from-file=${key}=${file}`);
      }
      const created = yield* proc
        .run({
          args: [
            "create",
            "secret",
            "generic",
            name,
            "-n",
            namespace,
            ...files,
          ],
          command: "kubectl",
        })
        .pipe(
          Effect.mapError(() =>
            hostOpsError("process", "kubectl create secret failed")
          )
        );
      if (created.exitCode !== 0) {
        return yield* hostOpsError(
          "process",
          `kubectl create secret exited with code ${created.exitCode}`
        );
      }
    })
  );

  return {
    exitCode: 0,
    stderr: [],
    stdout: [`created Secret ${name} in ${namespace} (values not printed)`],
  };
});
