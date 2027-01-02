import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import type { KubeObject } from "@homelab/apps-iac/deployer";
import { DateTime, Effect } from "effect";

import {
  check,
  confirmedRollbackPatch,
  deployerObjects,
  goodRolloutPatch,
  isAnotherObject,
  isRequestedObject,
  keepRevision,
  revisionOf,
  rollbackManifest,
  settled,
  statefulRollbackPods,
} from "../src/shared.ts";
import { skipPass } from "../src/state.ts";
import type { PassState } from "../src/state.ts";

const parse = (input: string) => JSON.parse(input);
const stringify = (input: unknown) => JSON.stringify(input);

test("typed rendered objects retain non-rollout intent", () =>
  Effect.runPromise(
    Effect.gen(function* renderedObjects() {
      const workload = {
        apiVersion: "apps/v1",
        kind: "StatefulSet",
        metadata: {
          creationTimestamp: null,
          annotations: { keep: "yes" },
          name: "app",
        },
        spec: { replicas: 2, template: {} },
        status: { readyReplicas: 2 },
      };
      const config = {
        apiVersion: "v1",
        kind: "ConfigMap",
        data: { key: "value" },
        metadata: { name: "config" },
      };
      const [tracked, untouched] = parse(
        stringify(yield* deployerObjects("rev", [workload, config]))
      );
      assert.deepEqual(untouched, config);
      assert.equal(tracked.metadata.annotations.keep, "yes");
      assert.equal(
        tracked.metadata.annotations["deployer.homelab/revision"],
        "rev"
      );
      assert.deepEqual(
        parse(tracked.metadata.annotations["deployer.homelab/intent"]),
        {
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          metadata: { annotations: { keep: "yes" }, name: "app" },
          spec: { replicas: 2 },
        }
      );
      assert.deepEqual(yield* deployerObjects("rev", []), []);
      assert.equal(
        (yield* Effect.result(
          deployerObjects("rev", [{ ...workload, spec: null }])
        ))._tag,
        "Failure"
      );
    })
  ));

test("rollout history records distinct templates and only confirms a matching rollback", () =>
  Effect.runPromise(
    Effect.gen(function* rolloutHistory() {
      const revision = "deployer.homelab/revision";
      const history = "deployer.homelab/history";
      const syncedAt = "deployer.homelab/synced-at";
      const rollbackId = "deployer.homelab/rollback-id";
      const template = {
        metadata: {},
        spec: { containers: [{ image: "app:v1" }] },
      };
      const workload = {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "app", namespace: "agents" },
        spec: { replicas: 1, template },
      };
      const cronJob = {
        apiVersion: "batch/v1",
        kind: "CronJob",
        metadata: { name: "untracked" },
      };
      const [current, untouched] = parse(
        stringify(yield* deployerObjects("first", [workload, cronJob]))
      );
      assert.deepEqual(untouched, cronJob);
      assert.equal(current.metadata.annotations[revision], "first");
      current.metadata.resourceVersion = "1";
      current.metadata.uid = "test-app";
      const record = (sha: string, at: string) =>
        Effect.gen(function* recordRollout() {
          const patch = parse(
            yield* check(yield* goodRolloutPatch(sha, at, stringify(current)))
          );
          Object.assign(
            current.metadata.annotations,
            patch.metadata.annotations
          );
          return parse(patch.metadata.annotations[history]);
        });
      const first = yield* record("first", "2026-01-01T00:00:00Z");
      current.metadata.annotations[revision] = "second";
      current.spec.template.spec.containers[0].image = "app:v2";
      const second = yield* record("second", "2026-01-02T00:00:00Z");
      assert.equal(second.good.revision, "second");
      assert.deepEqual(second.previous, first.good);

      current.metadata.annotations[revision] = "third";
      current.spec.template.metadata.annotations = {
        "kubectl.kubernetes.io/restartedAt": "now",
      };
      assert.deepEqual(yield* record("third", "2026-01-03T00:00:00Z"), second);
      assert.equal(
        current.metadata.annotations[syncedAt],
        "2026-01-03T00:00:00Z"
      );
      assert.notEqual(
        (yield* goodRolloutPatch("stale", "now", stringify(current))).exitCode,
        0
      );
      const malformed = {
        ...current,
        metadata: {
          ...current.metadata,
          annotations: { ...current.metadata.annotations, [history]: "{" },
        },
      };
      assert.equal(
        (yield* goodRolloutPatch("third", "now", stringify(malformed)))
          .exitCode,
        5
      );

      current.spec.replicas = 3;
      current.spec.progressDeadlineSeconds = 600;
      const request = stringify({
        app: { uid: "test-app" },
        id: "request",
        previous: { at: first.good.at, revision: "first" },
      });
      const restored = parse(
        yield* check(yield* rollbackManifest(request, stringify(current)))
      );
      assert.equal(restored.metadata.resourceVersion, "1");
      assert.equal(restored.metadata.uid, "test-app");
      assert.equal(restored.metadata.annotations[revision], "first");
      assert.equal(restored.metadata.annotations[rollbackId], "request");
      assert.equal(restored.metadata.annotations[history], undefined);
      assert.deepEqual(restored.spec, {
        replicas: 3,
        template: first.good.template,
      });
      restored.metadata.generation = 4;
      restored.metadata.annotations[history] =
        current.metadata.annotations[history];
      const confirmed = parse(
        yield* check(
          yield* confirmedRollbackPatch(request, "4", stringify(restored))
        )
      );
      assert.deepEqual(parse(confirmed.metadata.annotations[history]), {
        good: first.good,
        previous: second.good,
      });
      assert.notEqual(
        (yield* confirmedRollbackPatch(request, "5", stringify(restored)))
          .exitCode,
        0
      );
      restored.spec.template.spec.containers[0].env = [
        { name: "EXTERNAL", value: "kept" },
      ];
      assert.notEqual(
        (yield* confirmedRollbackPatch(request, "4", stringify(restored)))
          .exitCode,
        0
      );
    }).pipe(Effect.provide(NodeServices.layer))
  ));

const pod = (name: string, uid: string, revision: string, ready: boolean) => ({
  metadata: {
    labels: { "controller-revision-hash": revision },
    name,
    ownerReferences: [{ controller: true, kind: "StatefulSet", uid }],
    resourceVersion: "12",
    uid: "pod-uid",
  },
  status: {
    conditions: [{ status: ready ? "True" : "False", type: "Ready" }],
  },
});

test("StatefulSet rollback only replaces unready pods from the old revision", () =>
  Effect.runPromise(
    Effect.gen(function* rollbackPods() {
      const input = stringify({
        items: [
          pod("stuck", "app", "bad", false),
          pod("ready", "app", "bad", true),
          pod("restored", "app", "good", false),
          pod("unrelated", "other", "bad", false),
        ],
      });
      assert.equal(
        yield* check(yield* statefulRollbackPods("app", "good", input)),
        "stuck\tpod-uid\t12\n"
      );
      assert.equal(
        yield* check(yield* statefulRollbackPods("missing", "good", input)),
        "\n"
      );
    }).pipe(Effect.provide(NodeServices.layer))
  ));

const deployment = (image: string): KubeObject => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "app", namespace: "agents" },
  spec: { replicas: 1, template: { spec: { containers: [{ image }] } } },
});

test("an unchanged manifest keeps its revision", () =>
  Effect.runPromise(
    Effect.gen(function* keep() {
      const [first] = yield* deployerObjects("a".repeat(40), [
        deployment("app:1"),
      ]);
      const [same] = yield* deployerObjects("b".repeat(40), [
        deployment("app:1"),
      ]);
      const [changed] = yield* deployerObjects("b".repeat(40), [
        deployment("app:2"),
      ]);
      assert.ok(first && same && changed);
      const live = stringify(first);
      assert.equal(revisionOf(keepRevision(same, live)), "a".repeat(40));
      assert.equal(revisionOf(keepRevision(changed, live)), "b".repeat(40));
      assert.equal(revisionOf(keepRevision(same, "")), "b".repeat(40));
    })
  ));

test("a confirmed revision is settled only while every replica runs", () => {
  const live = (status: object, hash = "h1") =>
    stringify({
      metadata: {
        annotations: {
          "deployer.homelab/hash": hash,
          "deployer.homelab/synced-hash": "h1",
          "deployer.homelab/synced-revision": "a",
        },
        generation: 2,
      },
      spec: { replicas: 1 },
      status,
    });
  const ready = {
    observedGeneration: 2,
    readyReplicas: 1,
    replicas: 1,
    updatedReplicas: 1,
  };
  assert.equal(settled("a", live(ready)), true);
  assert.equal(settled("b", live(ready)), false);
  assert.equal(settled("a", live(ready, "h2")), false);
  assert.equal(settled("a", live({ ...ready, readyReplicas: 0 })), false);
  assert.equal(settled("a", live({ ...ready, observedGeneration: 1 })), false);
  assert.equal(
    settled("a", live({ ...ready, currentRevision: "1", updateRevision: "2" })),
    false
  );
});

test("unchanged HEAD is rechecked within the anonymous API budget", () => {
  const previous: PassState = {
    checked: "2026-01-01T12:00:00Z",
    head: "head",
    rollback: "",
    seen: "2026-01-01T11:00:00Z",
    status: "done",
  };
  const due = (
    seconds: number,
    change: Partial<PassState> = {},
    head = "head",
    rollback = ""
  ) =>
    !skipPass(
      { ...previous, ...change },
      head,
      rollback,
      DateTime.makeUnsafe(Date.parse(previous.checked) + seconds * 1000)
    );
  assert.equal(due(540), false);
  assert.equal(due(600), true);
  assert.equal(due(60, {}, "next"), true);
  assert.equal(due(60, {}, ""), true);
  assert.equal(due(60, {}, "head", "rolled back"), true);
  assert.equal(due(120, { status: "pending" }), false);
  assert.equal(due(180, { status: "pending" }), true);
  assert.equal(
    due(60, { seen: "2026-01-01T11:55:00Z", status: "pending" }),
    true
  );
  const low = {
    remaining: 10,
    reset: Date.parse(previous.checked) / 1000 + 900,
  };
  assert.equal(due(60, low, "next"), false);
  assert.equal(due(180, low, "next"), false);
  assert.equal(due(240, low, "next"), true);
});

test("a rebuilt image at the same commit is recorded again", () =>
  Effect.runPromise(
    Effect.gen(function* rebuilt() {
      const revision = "a".repeat(40);
      const confirm = (image: string, annotations: object) =>
        goodRolloutPatch(
          revision,
          "2026-01-01T00:00:00Z",
          stringify({
            metadata: { annotations, resourceVersion: "1" },
            spec: { template: { spec: { containers: [{ image }] } } },
          })
        );
      const first = yield* confirm("app@sha256:1", {
        "deployer.homelab/hash": "h1",
        "deployer.homelab/revision": revision,
      });
      const synced = {
        ...parse(first.stdout).metadata.annotations,
        "deployer.homelab/revision": revision,
      };
      const same = yield* confirm("app@sha256:1", {
        ...synced,
        "deployer.homelab/hash": "h1",
      });
      assert.equal(same.stdout, "");
      const next = yield* confirm("app@sha256:2", {
        ...synced,
        "deployer.homelab/hash": "h2",
      });
      const recorded = parse(next.stdout).metadata.annotations;
      assert.equal(recorded["deployer.homelab/synced-hash"], "h2");
      const history = parse(recorded["deployer.homelab/history"]);
      assert.equal(
        history.good.template.spec.containers[0].image,
        "app@sha256:2"
      );
      assert.equal(
        history.previous.template.spec.containers[0].image,
        "app@sha256:1"
      );
    })
  ));

// One rule for every identity check: a field that is present with anything but
// the exact requested value makes the answer another object, whichever other
// fields are missing. Only a field that is left out is unreadable.
const identityStates = [
  "match",
  "absent",
  "differ",
  "miscased",
  "null",
  "number",
] as const;
for (const apiVersion of identityStates) {
  for (const kind of identityStates) {
    for (const namespace of identityStates) {
      for (const name of identityStates) {
        const states = [apiVersion, kind, namespace, name];
        test(`identity of an answer with apiVersion ${apiVersion}, kind ${kind}, namespace ${namespace}, name ${name}`, () => {
          const field = (state: string, value: string) => {
            if (state === "match") {
              return value;
            }
            if (state === "differ") {
              return `${value}-other`;
            }
            if (state === "miscased") {
              return value.toUpperCase();
            }
            if (state === "number") {
              return 7;
            }
            return state === "null" ? null : undefined;
          };
          const answer = stringify({
            apiVersion: field(apiVersion, "apps/v1"),
            kind: field(kind, "StatefulSet"),
            metadata: {
              name: field(name, "app"),
              namespace: field(namespace, "agents"),
            },
          });
          const request = ["apps/v1", "StatefulSet", "agents", "app"] as const;
          assert.equal(
            isRequestedObject(answer, ...request),
            states.every((state) => state === "match")
          );
          assert.equal(
            isAnotherObject(answer, ...request),
            states.some((state) => state !== "match" && state !== "absent")
          );
        });
      }
    }
  }
}

test("a kind in another casing is another object", () => {
  for (const kind of ["statefulset", "STATEFULSET", "Statefulset", ""]) {
    const answer = stringify({
      apiVersion: "apps/v1",
      kind,
      metadata: { name: "app", namespace: "agents" },
    });
    assert.equal(
      isRequestedObject(answer, "apps/v1", "StatefulSet", "agents", "app"),
      false
    );
    assert.equal(
      isAnotherObject(answer, "apps/v1", "StatefulSet", "agents", "app"),
      true
    );
  }
});

test("an answer with no identity field is neither requested nor another object", () => {
  for (const answer of [
    "",
    "{",
    "[]",
    "7",
    "{}",
    '{"metadata":"app"}',
    '{"metadata":null}',
  ]) {
    assert.equal(
      isRequestedObject(answer, "apps/v1", "StatefulSet", "agents", "app"),
      false
    );
    assert.equal(
      isAnotherObject(answer, "apps/v1", "StatefulSet", "agents", "app"),
      false
    );
  }
});
