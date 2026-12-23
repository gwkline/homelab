import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { ConfigProvider, Effect, Layer } from "effect";

import { runOnePasswordServiceAccount } from "../src/onepassword-sa.ts";
import { SecretPrompt } from "../src/prompt.ts";

describe("onepassword-sa", () => {
  it.effect("rejects unexpected CLI arguments with usage error", () =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      const err = yield* runOnePasswordServiceAccount(["extra"]).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeFileSystem.layer,
            makeProcessFake(script),
            Layer.succeed(SecretPrompt)(
              SecretPrompt.of({ readSecret: () => Effect.succeed("") })
            )
          )
        ),
        Effect.flip
      );
      expect(err.kind).toBe("usage");
    })
  );

  it.effect(
    "validates token prefix and applies secret via temp file + server-side apply",
    () =>
      Effect.gen(function* () {
        const script = makeProcessScript();
        script.results.push(
          {
            command: "kubectl",
            exitCode: 0,
            stderr: "",
            stdout: "external-secrets",
          },
          {
            command: "kubectl",
            exitCode: 0,
            stderr: "",
            stdout: "apiVersion: v1\nkind: Secret\n",
          },
          {
            command: "kubectl",
            exitCode: 0,
            stderr: "",
            stdout: "secret/onepassword-service-account serverside-applied\n",
          }
        );
        const token = "ops_test_token_value";
        const outcome = yield* runOnePasswordServiceAccount([]).pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeFileSystem.layer,
              makeProcessFake(script),
              Layer.succeed(SecretPrompt)(
                SecretPrompt.of({ readSecret: () => Effect.succeed("") })
              ),
              Layer.succeed(ConfigProvider.ConfigProvider)(
                ConfigProvider.fromEnv({
                  env: { OP_SERVICE_ACCOUNT_TOKEN: token },
                })
              )
            )
          )
        );
        expect(outcome.exitCode).toBe(0);
        expect(script.calls).toHaveLength(3);
        const [, createCall, applyCall] = script.calls;
        expect(createCall?.args.join(" ")).not.toContain(token);
        expect(
          createCall?.args.some((arg) => arg.startsWith("--from-file=token="))
        ).toBe(true);
        expect(applyCall?.args).toContain("--server-side");
        expect(applyCall?.stdin).toBe("apiVersion: v1\nkind: Secret\n");
      })
  );

  it.effect("rejects invalid token prefix from prompt", () =>
    Effect.gen(function* () {
      const script = makeProcessScript();
      script.results.push({
        command: "kubectl",
        exitCode: 0,
        stderr: "",
        stdout: "external-secrets",
      });
      const err = yield* runOnePasswordServiceAccount([]).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeFileSystem.layer,
            makeProcessFake(script),
            Layer.succeed(SecretPrompt)(
              SecretPrompt.of({ readSecret: () => Effect.succeed("bad_token") })
            ),
            Layer.succeed(ConfigProvider.ConfigProvider)(
              ConfigProvider.fromEnv({ env: {} })
            )
          )
        ),
        Effect.flip
      );
      expect(err.kind).toBe("validation");
      expect(err.message).toContain("ops_");
    })
  );
});
