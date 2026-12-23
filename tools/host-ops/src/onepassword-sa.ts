import path from "node:path";

import { Process } from "@homelab/process/process";
import { Config, Effect } from "effect";
import { FileSystem } from "effect/FileSystem";

import type { CliOutcome, HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";
import { SecretPrompt } from "./prompt.ts";

const NAMESPACE = "external-secrets";
const SECRET_NAME = "onepassword-service-account";

const validateToken = (token: string): Effect.Effect<string, HostOpsError> => {
  if (token.length === 0) {
    return Effect.fail(
      hostOpsError(
        "validation",
        "FATAL: no token — set OP_SERVICE_ACCOUNT_TOKEN, pipe it, or paste it"
      )
    );
  }
  if (!token.startsWith("ops_")) {
    return Effect.fail(
      hostOpsError(
        "validation",
        "FATAL: value does not look like a 1Password service-account token (expected the ops_... secret shown once at SA creation)"
      )
    );
  }
  return Effect.succeed(token);
};

export const runOnePasswordServiceAccount = (
  args: readonly string[] = []
): Effect.Effect<
  CliOutcome,
  HostOpsError,
  Process | FileSystem | SecretPrompt
> =>
  Effect.gen(function* runOnePasswordServiceAccountProgram() {
    if (args.length !== 0) {
      return yield* hostOpsError(
        "usage",
        `usage: onepassword-sa   (takes no arguments; the Secret goes only to namespace ${NAMESPACE})`
      );
    }

    const proc = yield* Process;
    const nsResult = yield* proc
      .run({
        args: ["get", "namespace", NAMESPACE],
        command: "kubectl",
      })
      .pipe(
        Effect.mapError(() =>
          hostOpsError(
            "preflight",
            `FATAL: namespace ${NAMESPACE} not found; install ESO first (kubectl apply --server-side -k deploy/eso/base)`
          )
        )
      );
    if (nsResult.exitCode !== 0) {
      return yield* hostOpsError(
        "preflight",
        `FATAL: namespace ${NAMESPACE} not found; install ESO first (kubectl apply --server-side -k deploy/eso/base)`
      );
    }

    const envToken = yield* Config.String("OP_SERVICE_ACCOUNT_TOKEN").pipe(
      Config.withDefault(""),
      Effect.mapError(() =>
        hostOpsError("validation", "invalid OP_SERVICE_ACCOUNT_TOKEN config")
      )
    );
    const prompt = yield* SecretPrompt;
    const rawToken =
      envToken.length > 0
        ? envToken
        : yield* prompt.readSecret(
            "Paste 1Password service-account token (input hidden): "
          );
    const token = yield* validateToken(rawToken);

    const fs = yield* FileSystem;
    yield* Effect.scoped(
      Effect.gen(function* applySecretProgram() {
        const tmpDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "op-sa-" })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed to create temporary directory")
            )
          );
        const tokenFile = path.join(tmpDir, "token");
        yield* fs
          .writeFileString(tokenFile, token, { mode: 0o600 })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("io", "failed to write temporary token file")
            )
          );

        const rendered = yield* proc
          .run({
            args: [
              "create",
              "secret",
              "generic",
              SECRET_NAME,
              "--namespace",
              NAMESPACE,
              `--from-file=token=${tokenFile}`,
              "--dry-run=client",
              "-o",
              "yaml",
            ],
            command: "kubectl",
          })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("process", "kubectl create secret failed")
            )
          );
        if (rendered.exitCode !== 0) {
          return yield* hostOpsError(
            "process",
            `kubectl create secret exited with code ${rendered.exitCode}`
          );
        }

        const applied = yield* proc
          .run({
            args: [
              "apply",
              "--server-side",
              "--field-manager=onepassword-bootstrap",
              "--force-conflicts",
              "-f",
              "-",
            ],
            command: "kubectl",
            stdin: rendered.stdout,
          })
          .pipe(
            Effect.mapError(() =>
              hostOpsError("process", "kubectl apply failed")
            )
          );
        if (applied.exitCode !== 0) {
          return yield* hostOpsError(
            "process",
            `kubectl apply exited with code ${applied.exitCode}`
          );
        }
      })
    );

    return {
      exitCode: 0,
      stderr: [],
      stdout: [
        `==> ${SECRET_NAME} applied in namespace '${NAMESPACE}'`,
        "==> verify: kubectl get clustersecretstore onepassword   (READY True)",
      ],
    };
  });
