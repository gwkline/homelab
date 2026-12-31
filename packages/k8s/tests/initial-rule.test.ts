// The one rule for a WatchList's initial events, held against every kind the
// shared watch serves: what cannot be read or told apart is never live, and
// an object that does not decode costs a feed nothing but that object.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe } from "vitest";

import type { ResourceEvent } from "../src/errors.ts";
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
      const { published, statuses } = yield* watching([...lines, end]);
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

  // The object no decoder reads keeps its identity and nothing else.
  const unread = (type: string, name = "a", uid = "uid-a") => ({
    object: { metadata: identity(name, uid) },
    type,
  });
  const read = label === "externalSecrets" ? 1 : 0;
  const watching = (lines: readonly unknown[]) =>
    Effect.gen(function* () {
      const watch = yield* heldWatch(watched);
      for (const sent of lines) {
        yield* watch.send(sent);
      }
      yield* delivered;
      return watch;
    });
  const shape = (published: readonly ResourceEvent<unknown>[]) =>
    published.map((event) =>
      event.type === "SYNC" ? event.values.length : event.type
    );

  for (const type of ["ADDED", "MODIFIED", "DELETED"]) {
    it.effect(`refuses a ${type} that changes an object's uid`, () =>
      refused([line("ADDED"), line(type, "a", "uid-b")])
    );

    it.effect(`drops a live ${type} that changes an object's uid`, () =>
      Effect.gen(function* () {
        const { published, statuses } = yield* watching([
          line("ADDED"),
          end,
          line(type, "a", "uid-b"),
        ]);
        assert.deepEqual(shape(published), [1]);
        assert.deepEqual(statuses, ["live", "reconnecting"]);
      })
    );

    it.effect(`stays live past an undecodable ${type}`, () =>
      Effect.gen(function* () {
        const before = type === "DELETED" ? 0 : 1;
        const { published, statuses } = yield* watching([
          line("ADDED"),
          unread("ADDED", "b", "uid-b"),
          unread(type),
          end,
          unread(type, "b", "uid-b"),
          line("ADDED", "c", "uid-c"),
        ]);
        // An ExternalSecret that does not decode is a row that reads unknown.
        assert.deepEqual(shape(published), [
          before + read,
          ...(read ? [type] : []),
          "ADDED",
        ]);
        assert.notInclude(statuses, "reconnecting");
      })
    );
  }

  for (const type of ["ADDED", "MODIFIED", "DELETED"]) {
    it.effect(`drops a live ${type} of a held name without a uid`, () =>
      Effect.gen(function* () {
        const { published, statuses } = yield* watching([
          line("ADDED"),
          end,
          line(type, "a", ""),
        ]);
        assert.deepEqual(shape(published), [1]);
        assert.deepEqual(statuses, ["live", "reconnecting"]);
      })
    );
  }

  it.effect("drops a live delete that names nothing", () =>
    Effect.gen(function* () {
      const { published, statuses } = yield* watching([
        line("ADDED"),
        end,
        { object: { metadata: {} }, type: "DELETED" },
      ]);
      assert.deepEqual(shape(published), [1]);
      assert.deepEqual(statuses, ["live", "reconnecting"]);
    })
  );

  it.effect("skips an addition that neither decodes nor names itself", () =>
    Effect.gen(function* () {
      if (label === "externalSecrets") {
        return;
      }
      const junk = { object: { metadata: { name: 7 } }, type: "ADDED" };
      const { published } = yield* watching([junk, line("ADDED"), end, junk]);
      assert.deepEqual(shape(published), [1]);
    })
  );

  it.effect("lets a deleted name come back with a new uid", () =>
    Effect.gen(function* () {
      const { published, statuses } = yield* watching([
        line("ADDED"),
        end,
        line("BOOKMARK"),
        line("DELETED"),
        line("ADDED", "a", "uid-b"),
        line("MODIFIED", "a", "uid-b"),
      ]);
      assert.deepEqual(shape(published), [1, "DELETED", "ADDED", "MODIFIED"]);
      assert.notInclude(statuses, "reconnecting");
    })
  );

  for (const before of [true, false]) {
    it.effect(`fails on an ERROR ${before ? "before" : "after"} the end`, () =>
      Effect.gen(function* () {
        const error = { object: { code: 410 }, type: "ERROR" };
        const { published, statuses } = yield* watching(
          before ? [line("ADDED"), error] : [line("ADDED"), end, error]
        );
        assert.deepEqual(shape(published), before ? [] : [1]);
        assert.strictEqual(statuses.at(-1), "reconnecting");
      })
    );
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
