import { it } from "@effect/vitest";
import { kubernetesError } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { Context, Effect, Layer, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { ExternalSecretsState } from "./external-secrets.ts";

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
