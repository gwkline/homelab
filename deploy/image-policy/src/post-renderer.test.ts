import { it } from "@effect/vitest";
import { Effect, Result, Sink, Stream } from "effect";
import { layerTest } from "effect/Stdio";
import { assert } from "vitest";

import { decodeConfiguration, decodeYamlDocuments } from "../src/decode.ts";
import { hardenDocuments, postRendererProgram } from "../src/post-renderer.ts";
import type {
  MutatingWebhook,
  MutatingWebhookConfiguration,
} from "../src/schema.ts";
import {
  STATUS_EXCLUSION_EXPRESSION,
  STATUS_EXCLUSION_NAME,
} from "../src/schema.ts";

interface FixtureCondition {
  readonly expression?: string;
  readonly name: string;
  readonly [key: string]: unknown;
}

interface FixtureWebhook {
  readonly name: string;
  failurePolicy: string;
  matchConditions?: FixtureCondition[] | null;
  readonly [key: string]: unknown;
}

interface FixtureDocument {
  readonly kind: string;
  readonly metadata: { name: string };
  readonly webhooks: FixtureWebhook[];
  readonly [key: string]: unknown;
}

const webhook = (): FixtureWebhook => ({
  clientConfig: { service: { name: "webhook", namespace: "cosign-system" } },
  failurePolicy: "Fail",
  name: "policy.sigstore.dev",
  namespaceSelector: {
    matchLabels: { "policy.sigstore.dev/include": "true" },
  },
  rules: [
    {
      operations: ["CREATE", "UPDATE"],
      resources: ["pods", "pods/status"],
    },
  ],
});

const configuration = (): FixtureDocument => ({
  kind: "MutatingWebhookConfiguration",
  metadata: { name: "policy.sigstore.dev" },
  webhooks: [webhook()],
});

const validating = (): FixtureDocument => ({
  kind: "ValidatingWebhookConfiguration",
  metadata: { name: "policy.sigstore.dev" },
  webhooks: [structuredClone(webhook())],
});

const documents = (): FixtureDocument[] => [configuration(), validating()];

const webhookOf = (
  value: MutatingWebhookConfiguration
): MutatingWebhook | undefined => {
  const [first] = value.webhooks ?? [];
  return first;
};

it.effect("only the status predicate changes", () =>
  Effect.gen(function* onlyStatusPredicate() {
    const original = documents();
    const untouched = structuredClone(original);
    const actual = yield* hardenDocuments(original);
    assert.deepEqual(original, untouched);
    assert.lengthOf(actual, 2);
    assert.deepEqual(actual[1], original[1]);
    const decoded = yield* decodeConfiguration(actual[0]);
    assert.deepEqual(webhookOf(decoded)?.matchConditions, [
      {
        expression: STATUS_EXCLUSION_EXPRESSION,
        name: STATUS_EXCLUSION_NAME,
      },
    ]);
    const expected = structuredClone(original);
    const target = expected[0]?.webhooks[0];
    assert.isDefined(target);
    if (target !== undefined) {
      target.matchConditions = [
        {
          expression: STATUS_EXCLUSION_EXPRESSION,
          name: STATUS_EXCLUSION_NAME,
        },
      ];
    }
    assert.deepEqual(actual, expected);
    assert.include(STATUS_EXCLUSION_EXPRESSION, "!has(request.subResource)");
  })
);

it.effect("preserves other conditions and is idempotent", () =>
  Effect.gen(function* preservesConditions() {
    const original = documents();
    const existing = {
      expression: "true",
      extra: "kept",
      name: "another-required-check",
    };
    const target = original[0]?.webhooks[0];
    assert.isDefined(target);
    if (target !== undefined) {
      target.matchConditions = [existing];
    }
    const actual = yield* hardenDocuments(original);
    const decoded = yield* decodeConfiguration(actual[0]);
    assert.deepEqual(webhookOf(decoded)?.matchConditions?.[0], existing);
    const twice = yield* hardenDocuments(actual);
    assert.deepEqual(twice, actual);
  })
);

it.effect("refuses a fail-open policy", () =>
  Effect.gen(function* refusesFailOpen() {
    const original = documents();
    const target = original[0]?.webhooks[0];
    assert.isDefined(target);
    if (target !== undefined) {
      target.failurePolicy = "Ignore";
    }
    const result = yield* Effect.result(hardenDocuments(original));
    assert.isTrue(Result.isFailure(result));
    if (Result.isFailure(result)) {
      assert.equal(result.failure.kind, "fail-open");
    }
  })
);

it.effect("treats null match conditions like absent match conditions", () =>
  Effect.gen(function* nullConditions() {
    const original = configuration();
    const [target] = original.webhooks;
    assert.isDefined(target);
    if (target !== undefined) {
      target.matchConditions = null;
    }
    const hardened = yield* hardenDocuments([original]);
    const expected = yield* hardenDocuments([configuration()]);
    assert.deepEqual(hardened, expected);
  })
);

it.effect("refuses a missing or duplicate workload webhook", () =>
  Effect.gen(function* refusesCount() {
    const missing = yield* Effect.result(hardenDocuments([]));
    assert.isTrue(Result.isFailure(missing));
    if (Result.isFailure(missing)) {
      assert.equal(missing.failure.kind, "webhook-count");
    }
    const duplicate = yield* Effect.result(
      hardenDocuments([configuration(), structuredClone(configuration())])
    );
    assert.isTrue(Result.isFailure(duplicate));
    if (Result.isFailure(duplicate)) {
      assert.equal(duplicate.failure.kind, "webhook-count");
    }
  })
);

it.effect(
  "the renderer reads stdin and writes hardened multi-document YAML",
  () =>
    Effect.gen(function* rendererReadsStdin() {
      const input = [
        "kind: MutatingWebhookConfiguration",
        "metadata:",
        "  name: policy.sigstore.dev",
        "webhooks:",
        "  - name: policy.sigstore.dev",
        "    failurePolicy: Fail",
        "---",
        "kind: ConfigMap",
        "metadata:",
        "  name: unrelated",
      ].join("\n");
      const chunks: string[] = [];
      const decoder = new TextDecoder();
      const stdio = layerTest({
        stdin: Stream.encodeText(Stream.make(input)),
        stdout: () =>
          Sink.forEachArray((batch) =>
            Effect.sync(() => {
              for (const chunk of batch) {
                chunks.push(
                  typeof chunk === "string" ? chunk : decoder.decode(chunk)
                );
              }
            })
          ),
      });
      yield* postRendererProgram.pipe(Effect.provide(stdio));
      const output = chunks.join("");
      assert.include(output, "exclude-status-updates");
      assert.include(output, "ConfigMap");
      const rendered = yield* decodeYamlDocuments(output);
      assert.lengthOf(rendered, 2);
    })
);
