import { Process, expectSuccess } from "@homelab/process";
import { Equal, Effect, Schema, Stream } from "effect";
import { Stdio as StdioTag } from "effect/Stdio";
import type { Stdio as StdioService } from "effect/Stdio";

import { decodeConfigurationJson, encodeJson } from "./decode.ts";
import type { ImagePolicyError } from "./errors.ts";
import { imagePolicyError } from "./errors.ts";
import { hardenConfiguration } from "./post-renderer.ts";
import type { MutatingWebhookConfiguration } from "./schema.ts";
import {
  CONFIGURATION_NAME,
  STATUS_EXCLUSION_NAME,
  WORKLOAD_WEBHOOK_NAME,
} from "./schema.ts";

export interface HardenOptions {
  readonly kubeconfig: string;
  readonly server?: string;
}

// The JSON patch operations kubectl accepts for this change. The `op` set is
// closed because anything else would rewrite more than matchConditions.
export const PatchOperations = Schema.Literals(["test", "add"]);
export type PatchOperation = typeof PatchOperations.Type;

export interface JsonPatch {
  readonly op: PatchOperation;
  readonly path: string;
  readonly value: unknown;
}

// A test-then-add at the exact index keeps kubectl from patching a webhook
// that moved between the read and the write.
export const patchOperations = (
  configuration: MutatingWebhookConfiguration
): readonly JsonPatch[] => {
  const patches: JsonPatch[] = [];
  for (const [index, webhook] of (configuration.webhooks ?? []).entries()) {
    if (webhook.name !== WORKLOAD_WEBHOOK_NAME) {
      continue;
    }
    patches.push(
      {
        op: "test",
        path: `/webhooks/${index}/name`,
        value: webhook.name,
      },
      {
        op: "add",
        path: `/webhooks/${index}/matchConditions`,
        value: webhook.matchConditions ?? [],
      }
    );
  }
  return patches;
};

// The helper changed only matchConditions. Everything admission depends on
// must be byte-identical afterwards; a mismatch is an error, not a log line.
const verifyError = (detail: string) =>
  imagePolicyError("verify", `Image-policy verification failed: ${detail}`);

export const verifyHardening = (
  original: MutatingWebhookConfiguration,
  actual: MutatingWebhookConfiguration,
  hardened: MutatingWebhookConfiguration
): Effect.Effect<void, ImagePolicyError> =>
  Effect.gen(function* verifyHardeningEffect() {
    const before = original.webhooks ?? [];
    const after = actual.webhooks ?? [];
    if (before.length !== after.length) {
      return yield* verifyError("the webhook count changed");
    }
    for (const [index, oldWebhook] of before.entries()) {
      const newWebhook = after[index];
      if (newWebhook === undefined) {
        return yield* verifyError("a webhook disappeared");
      }
      if (oldWebhook.name !== newWebhook.name) {
        return yield* verifyError("a webhook name changed");
      }
      if (!Equal.equals(oldWebhook["rules"], newWebhook["rules"])) {
        return yield* verifyError("admission rules changed");
      }
      if (
        !Equal.equals(
          oldWebhook["namespaceSelector"],
          newWebhook["namespaceSelector"]
        )
      ) {
        return yield* verifyError("the namespace selector changed");
      }
      if (oldWebhook.failurePolicy !== newWebhook.failurePolicy) {
        return yield* verifyError("the failure policy changed");
      }
      if (newWebhook.name !== WORKLOAD_WEBHOOK_NAME) {
        continue;
      }
      const expected = (hardened.webhooks ?? []).find(
        (webhook) => webhook.name === WORKLOAD_WEBHOOK_NAME
      );
      if (
        expected === undefined ||
        !Equal.equals(newWebhook.matchConditions, expected.matchConditions)
      ) {
        return yield* verifyError(
          `the ${STATUS_EXCLUSION_NAME} condition is missing`
        );
      }
    }
  });

const kubectlFailure = () =>
  imagePolicyError(
    "kubectl",
    "Image-policy kubectl operation failed; inspect cluster health"
  );

// The run-after-Helm path from the README: read the live configuration,
// dry-run the patch server-side, apply it, then read it back and prove the
// change is exactly the status exclusion.
export const hardenLive = (
  options: HardenOptions
): Effect.Effect<string, ImagePolicyError, Process> =>
  Effect.gen(function* hardenLiveEffect() {
    const process = yield* Process;
    const base = [
      "--kubeconfig",
      options.kubeconfig,
      "--insecure-skip-tls-verify=false",
      "--request-timeout=20s",
      ...(options.server === undefined ? [] : ["--server", options.server]),
    ];
    const runKubectl = (args: readonly string[]) =>
      process
        .run({
          args: [...base, ...args],
          command: "kubectl",
          timeoutMs: 40_000,
        })
        .pipe(Effect.flatMap(expectSuccess), Effect.mapError(kubectlFailure));
    const get = [
      "get",
      "mutatingwebhookconfiguration",
      CONFIGURATION_NAME,
      "-o",
      "json",
    ];
    const original = yield* runKubectl(get).pipe(
      Effect.flatMap((result) => decodeConfigurationJson(result.stdout))
    );
    const hardenedResult = yield* hardenConfiguration(original);
    if (hardenedResult.hardened !== 1) {
      return yield* imagePolicyError(
        "webhook-count",
        "Expected exactly one Sigstore workload mutating webhook"
      );
    }
    const patches = patchOperations(hardenedResult.configuration);
    const patchBody = yield* encodeJson(patches);
    const patch = [
      "patch",
      "mutatingwebhookconfiguration",
      CONFIGURATION_NAME,
      "--type=json",
      "-p",
      patchBody,
    ];
    yield* runKubectl([...patch, "--dry-run=server"]);
    yield* runKubectl(patch);
    const applied = yield* runKubectl(get).pipe(
      Effect.flatMap((result) => decodeConfigurationJson(result.stdout))
    );
    yield* verifyHardening(original, applied, hardenedResult.configuration);
    return "Verified status-only exclusion; image rules, namespace scope and fail-closed admission preserved";
  });

const writeLine = (
  stdio: StdioService,
  text: string
): Effect.Effect<void, ImagePolicyError> =>
  Stream.make(`${text}\n`).pipe(
    Stream.run(stdio.stdout()),
    Effect.mapError(() => imagePolicyError("io", "Could not write the result"))
  );

const parseArguments = (
  arguments_: readonly string[]
): Effect.Effect<HardenOptions, ImagePolicyError> => {
  let kubeconfig: string | undefined;
  let server: string | undefined;
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--kubeconfig") {
      kubeconfig = arguments_[index + 1];
      index += 1;
    } else if (argument === "--server") {
      server = arguments_[index + 1];
      index += 1;
    }
  }
  if (kubeconfig === undefined) {
    return Effect.fail(imagePolicyError("usage", "--kubeconfig is required"));
  }
  return Effect.succeed(
    server === undefined ? { kubeconfig } : { kubeconfig, server }
  );
};

export const hardenProgram: Effect.Effect<
  string,
  ImagePolicyError,
  Process | StdioService
> = Effect.gen(function* hardenProgramEffect() {
  const stdio = yield* StdioTag;
  const options = yield* parseArguments(yield* stdio.args);
  const message = yield* hardenLive(options);
  yield* writeLine(stdio, message);
  return message;
});
