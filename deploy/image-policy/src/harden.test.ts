import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Effect, Result } from "effect";
import { assert } from "vitest";

import { decodeConfiguration, encodeJson } from "../src/decode.ts";
import { hardenLive, patchOperations, verifyHardening } from "../src/harden.ts";
import { hardenConfiguration } from "../src/post-renderer.ts";
import {
  STATUS_EXCLUSION_EXPRESSION,
  STATUS_EXCLUSION_NAME,
} from "../src/schema.ts";

interface RawCondition {
  readonly expression?: string;
  readonly name: string;
  readonly [key: string]: unknown;
}

interface RawWebhook {
  name: string;
  failurePolicy: string;
  matchConditions?: RawCondition[];
  readonly [key: string]: unknown;
}

interface RawConfiguration {
  apiVersion: string;
  kind: string;
  metadata: { name: string };
  webhooks: RawWebhook[];
  readonly [key: string]: unknown;
}

const otherWebhook = (): RawWebhook => ({
  failurePolicy: "Fail",
  name: "other-webhook",
  rules: [{ operations: ["CREATE"] }],
});

const targetWebhook = (): RawWebhook => ({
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

const originalRaw = (): RawConfiguration => ({
  apiVersion: "admissionregistration.k8s.io/v1",
  kind: "MutatingWebhookConfiguration",
  metadata: { name: "policy.sigstore.dev" },
  webhooks: [otherWebhook(), targetWebhook()],
});

const hardenedRaw = (): RawConfiguration => {
  const configuration = originalRaw();
  const target = configuration.webhooks.find(
    (webhook) => webhook.name === "policy.sigstore.dev"
  );
  if (target !== undefined) {
    target.matchConditions = [
      {
        expression: STATUS_EXCLUSION_EXPRESSION,
        name: STATUS_EXCLUSION_NAME,
      },
    ];
  }
  return configuration;
};

const withTarget = (
  configuration: RawConfiguration,
  update: (webhook: RawWebhook) => RawWebhook
): RawConfiguration => ({
  ...configuration,
  webhooks: configuration.webhooks.map((webhook) =>
    webhook.name === "policy.sigstore.dev" ? update(webhook) : webhook
  ),
});

const ok = (stdout: string): CommandResult => ({
  command: "kubectl",
  exitCode: 0,
  stderr: "",
  stdout,
});

it.effect("patches the exact workload webhook index", () =>
  Effect.gen(function* patchesIndex() {
    const original = yield* decodeConfiguration(originalRaw());
    const { configuration: hardened } = yield* hardenConfiguration(original);
    assert.deepEqual(patchOperations(hardened), [
      {
        op: "test",
        path: "/webhooks/1/name",
        value: "policy.sigstore.dev",
      },
      {
        op: "add",
        path: "/webhooks/1/matchConditions",
        value: [
          {
            expression: STATUS_EXCLUSION_EXPRESSION,
            name: STATUS_EXCLUSION_NAME,
          },
        ],
      },
    ]);
  })
);

it.effect("verification accepts the status-only change", () =>
  Effect.gen(function* acceptsStatus() {
    const original = yield* decodeConfiguration(originalRaw());
    const hardened = yield* decodeConfiguration(hardenedRaw());
    yield* verifyHardening(original, hardened, hardened);
  })
);

it.effect("verification rejects any other change", () =>
  Effect.gen(function* rejectsOther() {
    const original = yield* decodeConfiguration(originalRaw());
    const hardened = yield* decodeConfiguration(hardenedRaw());
    const variants = [
      {
        ...hardenedRaw(),
        webhooks: [...hardenedRaw().webhooks, otherWebhook()],
      },
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        name: "renamed-webhook",
      })),
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        rules: [{ operations: ["DELETE"] }],
      })),
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        namespaceSelector: {},
      })),
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        failurePolicy: "Ignore",
      })),
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        matchConditions: [],
      })),
    ];
    for (const variant of variants) {
      const actual = yield* decodeConfiguration(variant);
      const result = yield* Effect.result(
        verifyHardening(original, actual, hardened)
      );
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.equal(result.failure.kind, "verify");
      }
    }
  })
);

it.effect("verification leaves clientConfig alone", () =>
  Effect.gen(function* leavesClientConfig() {
    const original = yield* decodeConfiguration(originalRaw());
    const hardened = yield* decodeConfiguration(hardenedRaw());
    const changed = yield* decodeConfiguration(
      withTarget(hardenedRaw(), (webhook) => ({
        ...webhook,
        clientConfig: { service: { name: "changed" } },
      }))
    );
    yield* verifyHardening(original, changed, hardened);
  })
);

it.effect("the live helper dry-runs, applies, and re-reads", () =>
  Effect.gen(function* liveDryRun() {
    const script = makeProcessScript();
    script.results.push(
      ok(yield* encodeJson(originalRaw())),
      ok(""),
      ok(""),
      ok(yield* encodeJson(hardenedRaw()))
    );
    const message = yield* hardenLive({
      kubeconfig: "/tmp/kubeconfig",
    }).pipe(Effect.provide(makeProcessFake(script)));
    assert.include(message, "Verified status-only exclusion");
    assert.lengthOf(script.calls, 4);
    assert.equal(script.calls[0]?.command, "kubectl");
    assert.deepEqual(script.calls[0]?.args.slice(0, 4), [
      "--kubeconfig",
      "/tmp/kubeconfig",
      "--insecure-skip-tls-verify=false",
      "--request-timeout=20s",
    ]);
    assert.include(script.calls[1]?.args.join(" ") ?? "", "--dry-run=server");
  })
);

it.effect(
  "the live helper fails when the cluster kept a different policy",
  () =>
    Effect.gen(function* liveVerifyFails() {
      const script = makeProcessScript();
      script.results.push(
        ok(yield* encodeJson(originalRaw())),
        ok(""),
        ok(""),
        ok(
          yield* encodeJson(
            withTarget(hardenedRaw(), (webhook) => ({
              ...webhook,
              rules: [{ operations: ["DELETE"] }],
            }))
          )
        )
      );
      const result = yield* Effect.result(
        hardenLive({ kubeconfig: "/tmp/kubeconfig" }).pipe(
          Effect.provide(makeProcessFake(script))
        )
      );
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.equal(result.failure.kind, "verify");
      }
    })
);

it.effect("a failed kubectl call is a typed kubectl error", () =>
  Effect.gen(function* kubectlFails() {
    const script = makeProcessScript();
    script.results.push({
      command: "kubectl",
      exitCode: 1,
      stderr: "denied",
      stdout: "",
    });
    const result = yield* Effect.result(
      hardenLive({ kubeconfig: "/tmp/kubeconfig" }).pipe(
        Effect.provide(makeProcessFake(script))
      )
    );
    assert.isTrue(Result.isFailure(result));
    if (Result.isFailure(result)) {
      assert.equal(result.failure.kind, "kubectl");
    }
  })
);
