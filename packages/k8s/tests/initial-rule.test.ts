// The one rule for a WatchList's initial events, held against every kind the
// shared watch serves: what cannot be read or told apart is never live, and
// only progress keeps an unfinished snapshot waiting.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import { cronJobSpec } from "../src/kinds/cronjob.ts";
import { deploymentSpec } from "../src/kinds/deployment.ts";
import { eventSpec } from "../src/kinds/event.ts";
import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { ingressSpec } from "../src/kinds/ingress.ts";
import { jobSpec } from "../src/kinds/job.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import { replicaSetSpec } from "../src/kinds/replicaset.ts";
import { serviceSpec } from "../src/kinds/service.ts";
import { statefulSetSpec } from "../src/kinds/statefulset.ts";
import type { KindSpec } from "../src/registry.ts";
import { delivered, end, heldWatch } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";

const containers = [{ image: "fixture:1", name: "app" }];
const template = { spec: { containers } };
const selector = { matchLabels: {} };

const kind =
  <A>(spec: KindSpec<A>): Watched =>
  (kubernetes, hooks) =>
    kubernetes.watchKind(spec, hooks);

// Each of the non-polled watches, with the least object its decoder reads.
const KINDS: readonly [string, Watched, object][] = [
  ["namespaces", kind(namespaceSpec), { status: { phase: "Active" } }],
  [
    "events",
    kind(eventSpec),
    {
      involvedObject: { kind: "Pod", name: "p" },
      message: "m",
      reason: "r",
      type: "Normal",
    },
  ],
  ["services", kind(serviceSpec), { spec: {} }],
  ["ingresses", kind(ingressSpec), { spec: { ingressClassName: "tailscale" } }],
  [
    "pods",
    (kubernetes, hooks) => kubernetes.watchPods(hooks),
    { spec: { containers }, status: {} },
  ],
  ["jobs", kind(jobSpec), { spec: { template } }],
  [
    "cronJobs",
    kind(cronJobSpec),
    {
      spec: {
        jobTemplate: {
          spec: { template: { spec: { containers, restartPolicy: "Never" } } },
        },
        schedule: "0 0 * * *",
      },
    },
  ],
  ["deployments", kind(deploymentSpec), { spec: { template } }],
  ["replicaSets", kind(replicaSetSpec), { spec: { selector, template } }],
  [
    "statefulSets",
    kind(statefulSetSpec),
    { spec: { serviceName: "s", template } },
  ],
  [
    "nodes",
    (kubernetes, hooks) => kubernetes.watchNodes(hooks),
    { spec: {}, status: {} },
  ],
  ["externalSecrets", kind(externalSecretSpec), {}],
];

const identity = (name: string | undefined, uid: string | undefined) => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  generation: 1,
  name,
  namespace: "ns",
  uid,
});

describe.each(KINDS)("%s", (label, watched, body) => {
  const line = (
    type: string,
    name: string | undefined = "a",
    uid: string | undefined = "uid-a"
  ) => ({ object: { ...body, metadata: identity(name, uid) }, type });
  const nameless = (type: string) => ({
    object: { ...body, metadata: { ...identity("a", "uid-a"), name: "" } },
    type,
  });

  const refused = (lines: readonly unknown[]) =>
    Effect.gen(function* () {
      const { published, send, statuses } = yield* heldWatch(watched);
      for (const sent of [...lines, end]) {
        yield* send(sent);
      }
      yield* delivered;
      assert.deepEqual(published, []);
      assert.deepEqual(statuses, ["reconnecting"]);
    });

  it.effect("reads its own object", () =>
    Effect.gen(function* () {
      const { published, send } = yield* heldWatch(watched);
      yield* send(line("ADDED"));
      yield* send(end);
      yield* delivered;
      assert.deepEqual(
        published.map((event) =>
          event.type === "SYNC" ? event.values.length : event.type
        ),
        [1]
      );
    })
  );

  for (const type of ["ADDED", "MODIFIED", "DELETED"]) {
    it.effect(`refuses a ${type} that changes an object's uid`, () =>
      refused([line("ADDED"), line(type, "a", "uid-b")])
    );
    // An ExternalSecret that does not decode is a row that reads unknown.
    if (label !== "externalSecrets") {
      it.effect(`refuses an undecodable ${type}`, () =>
        refused([
          line("ADDED"),
          { object: { metadata: identity("a", "uid-a") }, type },
        ])
      );
    }
  }

  it.effect("refuses one uid under two names", () =>
    refused([line("ADDED"), line("ADDED", "b")])
  );

  for (const type of ["MODIFIED", "DELETED"]) {
    it.effect(`refuses a nameless ${type}`, () =>
      refused([line("ADDED"), nameless(type)])
    );
  }

  it.effect("drops a snapshot that only repeats itself", () =>
    Effect.gen(function* () {
      const { published, send, statuses } = yield* heldWatch(watched);
      for (let second = 0; second < 10; second += 1) {
        yield* send(line("ADDED"));
        yield* TestClock.adjust("1 second");
      }
      yield* delivered;
      assert.deepEqual(published, []);
      assert.deepEqual(statuses, ["reconnecting"]);
    })
  );
});

it.effect("a snapshot that never settles is dropped after a minute", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(kind(namespaceSpec));
    const metadata = identity("a", "uid-a");
    for (let step = 0; step < 12; step += 1) {
      assert.deepEqual(statuses, []);
      yield* send({
        object: {
          metadata,
          status: { phase: step % 2 === 0 ? "Active" : "Terminating" },
        },
        type: "MODIFIED",
      });
      yield* TestClock.adjust("5 seconds");
    }
    yield* delivered;
    assert.deepEqual(published, []);
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);

it.effect("an ExternalSecret that repeats without decoding is dropped", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(
      kind(externalSecretSpec)
    );
    const broken = { metadata: identity("a", "uid-a"), status: 7 };
    for (let second = 0; second < 10; second += 1) {
      yield* send({ object: broken, type: "ADDED" });
      yield* TestClock.adjust("1 second");
    }
    yield* delivered;
    assert.deepEqual(published, []);
    assert.deepEqual(statuses, ["reconnecting"]);
  })
);
