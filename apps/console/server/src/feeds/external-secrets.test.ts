import { it } from "@effect/vitest";
import { kubernetesError } from "@homelab/k8s/errors";
import { externalSecretSpec } from "@homelab/k8s/kinds/external-secrets";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { eventFor } from "@homelab/k8s/watch-event";
import {
  Context,
  Effect,
  Layer,
  Logger,
  Option,
  References,
  Stream,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";
import { assert, it as test } from "vitest";

import { credentialSyncOf, ExternalSecretsState } from "./external-secrets.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const metadata = { name: "onepassword", namespace: "agents", uid: "fixture" };

it.effect("both Secret sync sources recover when reader RBAC is granted", () =>
  Effect.gen(function* () {
    let allowed = false;
    const attempts: string[] = [];
    const kubernetes = Layer.succeed(Kubernetes, {
      watchKind: (spec, hooks) => {
        attempts.push(spec.name);
        if (!allowed) {
          return Stream.unwrap(
            Effect.as(
              hooks?.onStatus?.({ _tag: "permanent", reason: "forbidden" }) ??
                Effect.void,
              Stream.fail(kubernetesError("list", "forbidden", 403))
            )
          );
        }
        return Stream.fromEffect(
          Effect.map(spec.decode({ metadata }), (row) => ({
            type: "SYNC" as const,
            values: [row],
          }))
        );
      },
      watchNodes: () => Stream.empty,
      watchPods: () => Stream.empty,
    });
    const context = yield* Layer.build(
      ExternalSecretsState.layer.pipe(Layer.provide(kubernetes))
    );
    const state = Context.get(context, ExternalSecretsState);
    yield* state.changes.pipe(
      Stream.filter(
        ({ secrets, stores }) =>
          secrets.status === "permission-denied" &&
          stores.status === "permission-denied"
      ),
      Stream.runHead
    );
    allowed = true;
    yield* TestClock.adjust("999 millis");
    assert.deepEqual(attempts.toSorted(), [
      "clustersecretstores",
      "externalsecrets",
    ]);
    yield* TestClock.adjust("1 millis");
    const recovered = yield* state.changes.pipe(
      Stream.filter(
        ({ secrets, stores }) =>
          secrets.status === "live" && stores.status === "live"
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow)
    );
    assert.equal(recovered.secrets.rows[0]?.name, metadata.name);
    assert.equal(recovered.stores.rows[0]?.name, metadata.name);
  })
);

test("the credential sync aggregate carries counts without identifiers", () => {
  const aggregate = credentialSyncOf({
    secrets: {
      lastUpdatedAt: "2026-12-02T00:00:00.000Z",
      rows: (["failed", "ready"] as const).map((condition) => ({
        condition,
        lastSync: "2026-12-01T00:00:00.000Z",
        name: `synthetic-${condition}`,
        namespace: "synthetic",
        reason: condition === "failed" ? "SecretSyncedError" : null,
        refreshInterval: "1h",
        refreshPolicy: "Periodic",
        store: null,
        uid: condition,
      })),
      status: "live",
    },
    stores: { lastUpdatedAt: null, rows: [], status: "live" },
  });
  assert.deepEqual(aggregate, {
    failing: 1,
    lastSuccessAt: "2026-12-01T00:00:00.000Z",
    lastUpdatedAt: "2026-12-02T00:00:00.000Z",
    observed: 2,
    reasons: [{ count: 1, reason: "SecretSyncedError" }],
    status: "live",
    unknown: 0,
  });
});

const rawSecret = {
  metadata: {
    name: "canary-secret-name",
    namespace: "canary-namespace",
    uid: "canary-uid",
  },
  spec: {
    data: [
      {
        remoteRef: { key: "canary-vault-item", property: "canary-property" },
        secretKey: "canary-key",
      },
    ],
    secretStoreRef: { kind: "ClusterSecretStore", name: "canary-store" },
  },
  status: {
    conditions: [
      {
        message: "canary-provider-message",
        reason: "canary-free-text-reason",
        status: "False",
        type: "Ready",
      },
    ],
  },
};

it.effect("nothing identifying a secret leaves the aggregate or the logs", () =>
  Effect.gen(function* () {
    const logged: string[] = [];
    const capture = Logger.make(({ fiber, message }) => {
      logged.push(
        encodeJson([message, fiber.getRef(References.CurrentLogAnnotations)])
      );
    });
    const row = yield* externalSecretSpec.decode(rawSecret);
    const aggregate = credentialSyncOf({
      secrets: { lastUpdatedAt: null, rows: [row], status: "live" },
      stores: { lastUpdatedAt: null, rows: [], status: "live" },
    });
    const skipped = yield* eventFor(
      encodeJson({
        object: { ...rawSecret, status: { conditions: "canary-malformed" } },
        type: "MODIFIED",
      }),
      externalSecretSpec.decode
    ).pipe(Effect.provide(Logger.layer([capture])));

    assert.deepEqual(aggregate.reasons, [{ count: 1, reason: null }]);
    assert.notInclude(encodeJson(aggregate), "canary");
    assert.equal(skipped?.type, "MODIFIED");
    assert.include(logged.join(""), "counting an undecodable ExternalSecret");
    assert.notInclude(logged.join(""), "canary");
  })
);
