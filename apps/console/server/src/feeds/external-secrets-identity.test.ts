import { it } from "@effect/vitest";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { KubernetesFake } from "@homelab/k8s/fake";
import { externalSecretSpec } from "@homelab/k8s/kinds/external-secrets";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { KindSpec } from "@homelab/k8s/registry";
import { Context, Effect, Layer, Stream } from "effect";
import { assert } from "vitest";

import { credentialSyncOf, ExternalSecretsState } from "./external-secrets.ts";

type Change = readonly ["ADDED" | "MODIFIED" | "DELETED", unknown];

const resource = (
  metadata: Record<string, unknown>,
  status: "True" | "False" | null
) => ({
  metadata,
  status:
    status === null
      ? { conditions: "broken" }
      : { conditions: [{ status, type: "Ready" }] },
});
const row = (name: string, uid: string, status: "True" | "False") =>
  resource({ name, namespace: "synthetic", uid }, status);
const marker = row("marker", "marker", "True");

// Counts after the snapshot and the changes, excluding the closing marker.
const countsAfter = (items: readonly unknown[], changes: readonly Change[]) =>
  Effect.gen(function* () {
    const base = yield* Layer.build(KubernetesFake);
    const scripted = Layer.succeed(Kubernetes, {
      ...Context.get(base, Kubernetes),
      watchKind: <A>(spec: KindSpec<A>) => {
        if (spec.name !== externalSecretSpec.name) {
          return Stream.never;
        }
        return Stream.fromEffect(
          Effect.gen(function* () {
            const values = yield* Effect.forEach(items, spec.decode);
            const events: ResourceEvent<A>[] = [{ type: "SYNC", values }];
            for (const [type, object] of [
              ...changes,
              ["ADDED", marker] as const,
            ]) {
              events.push({ type, value: yield* spec.decode(object) });
            }
            return events;
          })
        ).pipe(
          Stream.flatMap(Stream.fromIterable),
          Stream.concat(Stream.never),
          Stream.orDie
        );
      },
    });
    const context = yield* Layer.build(
      ExternalSecretsState.layer.pipe(Layer.provide(scripted))
    );
    const state = yield* Context.get(
      context,
      ExternalSecretsState
    ).changes.pipe(
      Stream.filter(({ secrets }) =>
        secrets.rows.some(({ name }) => name === "marker")
      ),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption)
    );
    const { failing, observed, unknown } = credentialSyncOf(state);
    return [observed - 1, failing, unknown];
  });

it.live("rows sharing a uid under different names stay distinct", () =>
  Effect.gen(function* () {
    const healthy = row("healthy", "shared", "True");
    assert.deepEqual(
      yield* countsAfter(
        [row("failed", "shared", "False"), healthy],
        [["MODIFIED", healthy]]
      ),
      [2, 1, 0]
    );
  })
);

it.live("a late delete of an old uid keeps the replacement", () =>
  Effect.gen(function* () {
    assert.deepEqual(
      yield* countsAfter(
        [row("secret", "old", "True")],
        [
          ["ADDED", row("secret", "new", "False")],
          ["DELETED", row("secret", "old", "True")],
        ]
      ),
      [1, 1, 0]
    );
  })
);

it.live("a uid-only update and delete follow their one named row", () =>
  Effect.gen(function* () {
    const items = [row("secret", "one", "False")];
    const nameless = resource({ uid: "one" }, null);
    assert.deepEqual(
      yield* countsAfter(items, [["MODIFIED", nameless]]),
      [1, 0, 1]
    );
    assert.deepEqual(
      yield* countsAfter(items, [
        ["MODIFIED", nameless],
        ["DELETED", nameless],
      ]),
      [0, 0, 0]
    );
  })
);

it.live("rows with neither name nor uid do not inflate or clear", () =>
  Effect.gen(function* () {
    const anonymous = resource({}, null);
    const changes: Change[] = [
      ["ADDED", anonymous],
      ["MODIFIED", anonymous],
    ];
    assert.deepEqual(yield* countsAfter([], changes), [1, 0, 1]);
    // Nothing proves which row a delete without identity means.
    assert.deepEqual(
      yield* countsAfter([], [...changes, ["DELETED", anonymous]]),
      [1, 0, 1]
    );
    assert.deepEqual(
      yield* countsAfter([anonymous, anonymous], [["MODIFIED", anonymous]]),
      [2, 0, 2]
    );
  })
);

it.live("a delete that does not prove the object keeps the incident", () =>
  Effect.gen(function* () {
    const items = [
      row("failed", "one", "False"),
      row("healthy", "two", "True"),
    ];
    const unproven = { name: "failed", namespace: "synthetic" };
    for (const object of [
      resource(unproven, null),
      resource(unproven, "False"),
    ]) {
      assert.deepEqual(
        yield* countsAfter(items, [["DELETED", object]]),
        [2, 1, 0]
      );
    }
    // A row listed without a uid cannot be matched to any delete.
    assert.deepEqual(
      yield* countsAfter(
        [resource(unproven, "False")],
        [["DELETED", row("failed", "one", "False")]]
      ),
      [1, 0, 1]
    );
    assert.deepEqual(
      yield* countsAfter(items, [
        ["DELETED", resource({ ...unproven, uid: "one" }, null)],
      ]),
      [1, 0, 0]
    );
  })
);
