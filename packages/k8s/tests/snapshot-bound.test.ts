// The ninth review's cases: what a finished snapshot and an unfinished one are
// each owed.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { ingressSpec } from "../src/kinds/ingress.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import { delivered, end, heldWatch } from "./held-watch.ts";

const identity = (name: string | undefined, uid: string, namespace = "ns") => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  name,
  namespace,
  uid,
});

const ingress = (index: number, ingressClassName: string) => ({
  object: {
    metadata: identity(`i-${index}`, `uid-${index}`),
    spec: { ingressClassName },
  },
  type: "ADDED",
});

const ingresses = heldWatch((kubernetes, hooks) =>
  kubernetes.watchKind(ingressSpec, hooks)
);

const namespaces = heldWatch((kubernetes, hooks) =>
  kubernetes.watchKind(namespaceSpec, hooks)
);

const namespace = (type: string, index: number) => ({
  object: {
    metadata: identity(`n-${index}`, `uid-${index}`),
    status: { phase: "Active" },
  },
  type,
});

it.effect("a long tail of unreadable objects keeps the readable ones", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* ingresses;
    yield* send(ingress(0, "tailscale"));
    for (let index = 1; index <= 30; index += 1) {
      yield* TestClock.adjust("1 second");
      yield* send(ingress(index, "nginx"));
    }
    yield* send(end);
    yield* delivered;
    assert.deepEqual(
      published.map((event) =>
        event.type === "SYNC" ? event.values.length : event.type
      ),
      [1]
    );
    assert.notInclude(statuses, "reconnecting");
  })
);

it.effect("an object deleted and added again for a while is published", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* namespaces;
    for (let second = 0; second < 30; second += 1) {
      yield* send(namespace(second % 2 === 0 ? "ADDED" : "DELETED", 0));
      yield* TestClock.adjust("1 second");
    }
    yield* send(end);
    yield* delivered;
    assert.strictEqual(published.length, 1);
    assert.notInclude(statuses, "reconnecting");
  })
);

it.effect("deletes of objects never added cannot outlast the bound", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* namespaces;
    for (let index = 0; index < 120; index += 1) {
      yield* send(namespace("DELETED", index));
      yield* TestClock.adjust("5 seconds");
    }
    yield* delivered;
    assert.deepEqual(published, []);
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);

it.effect("a delete from another namespace keeps a nameless object", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(
      (kubernetes, hooks) => kubernetes.watchKind(externalSecretSpec, hooks)
    );
    yield* send({
      object: { metadata: identity(undefined, "u", "one") },
      type: "ADDED",
    });
    yield* send(end);
    yield* send({
      object: { metadata: identity(undefined, "u", "two") },
      type: "DELETED",
    });
    yield* delivered;
    assert.deepEqual(
      published.map((event) => event.type),
      ["SYNC"]
    );
    assert.deepEqual(statuses, ["live", "reconnecting"]);
  })
);

it.effect("a progress bookmark shows the wire is not silent", () =>
  Effect.gen(function* () {
    const { published, send } = yield* namespaces;
    yield* send(namespace("ADDED", 0));
    for (let step = 0; step < 4; step += 1) {
      yield* TestClock.adjust("9 seconds");
      yield* send({ object: { metadata: {} }, type: "BOOKMARK" });
    }
    yield* send(end);
    yield* delivered;
    assert.strictEqual(published.length, 1);
  })
);
