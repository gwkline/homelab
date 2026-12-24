import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import {
  check,
  confirmedRollbackPatch,
  deployerObjects,
  goodRolloutPatch,
  rollbackManifest,
  statefulRollbackPods,
} from "../src/shared.ts";

const parse = (input: string) => JSON.parse(input);
const stringify = (input: unknown) => JSON.stringify(input);

test("rendered objects flatten kubectl Lists and retain non-rollout intent", () =>
  Effect.runPromise(
    Effect.gen(function* renderedObjects() {
      const workload = {
        kind: "StatefulSet",
        metadata: { creationTimestamp: null, annotations: { keep: "yes" } },
        spec: { replicas: 2, template: {} },
        status: { readyReplicas: 2 },
      };
      const config = { kind: "ConfigMap", data: { key: "value" } };
      const result = yield* deployerObjects(
        "rev",
        [workload, { kind: "List", items: [config] }]
          .map((doc) => JSON.stringify(doc, null, 2))
          .join("\n")
      );
      assert.equal(result.exitCode, 0);
      const [tracked, untouched] = parse(result.stdout).items;
      assert.deepEqual(untouched, config);
      assert.equal(tracked.metadata.annotations.keep, "yes");
      assert.equal(
        tracked.metadata.annotations["deployer.homelab/revision"],
        "rev"
      );
      assert.deepEqual(
        parse(tracked.metadata.annotations["deployer.homelab/intent"]),
        {
          kind: "StatefulSet",
          metadata: { annotations: { keep: "yes" } },
          spec: { replicas: 2 },
        }
      );
      assert.deepEqual(
        parse((yield* deployerObjects("rev", "")).stdout).items,
        []
      );
      assert.equal((yield* deployerObjects("rev", "{")).exitCode, 4);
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
      const cronJob = { kind: "CronJob", metadata: { name: "untracked" } };
      const decorated = parse(
        yield* check(
          yield* deployerObjects(
            "first",
            [workload, cronJob].map((item) => stringify(item)).join("\n")
          )
        )
      );
      const [current, untouched] = decorated.items;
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
