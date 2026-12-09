import { Effect, Result, Stream } from "effect";
import { Stdio as StdioTag } from "effect/Stdio";
import type { Stdio as StdioService } from "effect/Stdio";

import {
  decodeConfiguration,
  decodeProbe,
  decodeYamlDocuments,
  encodeYamlDocuments,
} from "./decode.ts";
import type { ImagePolicyError } from "./errors.ts";
import { imagePolicyError } from "./errors.ts";
import type {
  MutatingWebhook,
  MutatingWebhookConfiguration,
} from "./schema.ts";
import {
  CONFIGURATION_KIND,
  CONFIGURATION_NAME,
  STATUS_EXCLUSION_EXPRESSION,
  STATUS_EXCLUSION_NAME,
  WORKLOAD_WEBHOOK_NAME,
} from "./schema.ts";

export interface HardenedConfiguration {
  readonly configuration: MutatingWebhookConfiguration;
  // The number of workload webhooks touched, not the number of webhooks the
  // chart rendered. The caller enforces "exactly one" across every document.
  readonly hardened: number;
}

interface HardenedDocument {
  readonly document: unknown;
  readonly hardened: number;
}

const fail = (kind: ImagePolicyError["kind"], message: string) =>
  Effect.fail(imagePolicyError(kind, message));

// A webhook keeps its failure policy: a chart that renders Ignore must fail
// the render instead of silently admitting unsigned homelab images.
const hardenWebhook = (
  webhook: MutatingWebhook
): Effect.Effect<MutatingWebhook, ImagePolicyError> => {
  if (webhook.failurePolicy !== "Fail") {
    return fail("fail-open", "Image admission must remain fail-closed");
  }
  const otherConditions = (webhook.matchConditions ?? []).filter(
    (condition) => condition.name !== STATUS_EXCLUSION_NAME
  );
  return Effect.succeed({
    ...webhook,
    matchConditions: [
      ...otherConditions,
      {
        expression: STATUS_EXCLUSION_EXPRESSION,
        name: STATUS_EXCLUSION_NAME,
      },
    ],
  });
};

export const hardenConfiguration = (
  configuration: MutatingWebhookConfiguration
): Effect.Effect<HardenedConfiguration, ImagePolicyError> =>
  Effect.gen(function* hardenConfigurationEffect() {
    const webhooks: MutatingWebhook[] = [];
    let hardened = 0;
    for (const webhook of configuration.webhooks ?? []) {
      if (webhook.name !== WORKLOAD_WEBHOOK_NAME) {
        webhooks.push(webhook);
        continue;
      }
      webhooks.push(yield* hardenWebhook(webhook));
      hardened += 1;
    }
    return {
      configuration: { ...configuration, webhooks },
      hardened,
    };
  });

const isWorkloadConfiguration = (document: unknown): boolean => {
  const probe = decodeProbe(document);
  return (
    Result.isSuccess(probe) &&
    probe.success.kind === CONFIGURATION_KIND &&
    probe.success.metadata?.name === CONFIGURATION_NAME
  );
};

const hardenDocument = (
  document: unknown
): Effect.Effect<HardenedDocument, ImagePolicyError> => {
  if (!isWorkloadConfiguration(document)) {
    return Effect.succeed({ document, hardened: 0 });
  }
  return Effect.flatMap(decodeConfiguration(document), (configuration) =>
    Effect.map(
      hardenConfiguration(configuration),
      (result): HardenedDocument => ({
        document: result.configuration,
        hardened: result.hardened,
      })
    )
  );
};

export const hardenDocuments = (
  documents: readonly unknown[]
): Effect.Effect<readonly unknown[], ImagePolicyError> =>
  Effect.gen(function* hardenDocumentsEffect() {
    const hardenedDocuments: unknown[] = [];
    let hardened = 0;
    for (const document of documents) {
      const result = yield* hardenDocument(document);
      hardened += result.hardened;
      hardenedDocuments.push(result.document);
    }
    if (hardened !== 1) {
      return yield* fail(
        "webhook-count",
        "Expected exactly one Sigstore workload mutating webhook"
      );
    }
    return hardenedDocuments;
  });

// The Helm post-renderer contract: rendered YAML on stdin, hardened YAML on
// stdout. Reading and writing stay at this edge so the hardening functions
// above are pure except for the error channel.
export const postRendererProgram: Effect.Effect<
  readonly unknown[],
  ImagePolicyError,
  StdioService
> = Effect.gen(function* postRendererEffect() {
  const stdio = yield* StdioTag;
  const text = yield* Stream.decodeText(stdio.stdin).pipe(
    Stream.runFold(
      () => "",
      (accumulated, chunk) => accumulated + chunk
    ),
    Effect.mapError(() =>
      imagePolicyError("io", "Could not read the rendered manifests")
    )
  );
  const documents = yield* decodeYamlDocuments(text);
  const hardened = yield* hardenDocuments(documents);
  yield* Stream.make(encodeYamlDocuments(hardened)).pipe(
    Stream.run(stdio.stdout()),
    Effect.mapError(() =>
      imagePolicyError("io", "Could not write the hardened manifests")
    )
  );
  return hardened;
});
