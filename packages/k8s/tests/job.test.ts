// The Job kind against a real in-process API server: the decoder boundary,
// the registration, and the wire events with a bad object skipped and logged.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import { Effect, Exit, FileSystem, Layer, Logger, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { decodeJob, jobSpec } from "../src/kinds/job.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { watchKind } from "../src/watch-kind.ts";
import { startFakeApi } from "./fake-api.ts";

const suspendCondition = {
  lastTransitionTime: "2026-12-09T00:12:00Z",
  message: "Job suspended",
  reason: "Suspended",
  status: "True",
  type: "Suspended",
} as const;

// A Job as the API sends it: a CronJob owner, the factory's batch spec,
// the pod template's image, and an observed active run.
const jobJson = (name: string) => ({
  metadata: {
    creationTimestamp: "2026-12-09T00:20:00Z",
    labels: { "factory.gwkline.io/issue": "53" },
    name,
    namespace: "sandbox",
    ownerReferences: [
      { controller: true, kind: "CronJob", name: "factory-orchestrator" },
    ],
  },
  spec: {
    activeDeadlineSeconds: 3600,
    backoffLimit: 0,
    completionMode: "NonIndexed",
    completions: 1,
    parallelism: 1,
    suspend: false,
    template: {
      spec: {
        containers: [
          {
            image: "ghcr.io/gwkline/homelab/factory/worker:latest",
            name: "worker",
          },
        ],
      },
    },
    ttlSecondsAfterFinished: 86_400,
  },
  status: {
    active: 1,
    conditions: [],
    startTime: "2026-12-09T00:20:02Z",
  },
});

it.effect("a full Job decodes every domain field honestly", () =>
  Effect.gen(function* () {
    const base = jobJson("factory-orchestrator-29321400");
    const decoded = yield* decodeJob({
      ...base,
      metadata: {
        ...base.metadata,
        creationTimestamp: "2026-12-09T00:05:00Z",
        labels: { "app.kubernetes.io/name": "factory" },
        ownerReferences: [
          { controller: false, kind: "ConfigMap", name: "factory-config" },
          { controller: true, kind: "CronJob", name: "factory-orchestrator" },
        ],
      },
      spec: {
        ...base.spec,
        activeDeadlineSeconds: 3900,
        backoffLimit: 2,
        completionMode: "Indexed",
        completions: 4,
        parallelism: 2,
        suspend: true,
      },
      status: {
        ...base.status,
        active: 1,
        completionTime: "2026-12-09T01:25:00Z",
        conditions: [suspendCondition],
        failed: 2,
        startTime: "2026-12-09T00:05:02Z",
        succeeded: 3,
      },
    });
    assert.deepEqual(decoded, {
      active: 1,
      activeDeadlineSeconds: 3900,
      backoffLimit: 2,
      completionMode: "Indexed",
      completionTime: "2026-12-09T01:25:00Z",
      completions: 4,
      conditions: [suspendCondition],
      created: "2026-12-09T00:05:00Z",
      failed: 2,
      images: ["ghcr.io/gwkline/homelab/factory/worker:latest"],
      labels: { "app.kubernetes.io/name": "factory" },
      name: "factory-orchestrator-29321400",
      namespace: "sandbox",
      owner: "factory-orchestrator",
      parallelism: 2,
      startTime: "2026-12-09T00:05:02Z",
      succeeded: 3,
      suspend: true,
      ttlSecondsAfterFinished: 86_400,
    });
  })
);

it.effect(
  "a Job with no observed status leaves counters absent and times null",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeJob({
        metadata: {
          creationTimestamp: "2026-12-09T00:31:07Z",
          name: "factory-issue-54-1796776267",
          namespace: "sandbox",
        },
        spec: {
          template: {
            spec: { containers: [{ image: "busybox:1.36", name: "worker" }] },
          },
        },
      });
      assert.equal(decoded.owner, null);
      assert.equal(decoded.completionTime, null);
      assert.equal(decoded.startTime, null);
      assert.isFalse(decoded.suspend);
      assert.deepEqual(decoded.labels, {});
      assert.deepEqual(decoded.conditions, []);
      assert.deepEqual(decoded.images, ["busybox:1.36"]);
      assert.equal(
        Object.keys(decoded).toSorted().join(","),
        "completionTime,conditions,created,images,labels,name,namespace,owner,startTime,suspend"
      );
    })
);

it.effect("an impossible count or an unknown literal is a typed issue", () =>
  Effect.gen(function* () {
    const sample = jobJson("factory-issue-55-1796776267");
    const withSpec = (patch: Record<string, unknown>) => ({
      ...sample,
      spec: { ...sample.spec, ...patch },
    });
    const withStatus = (patch: Record<string, unknown>) => ({
      ...sample,
      status: { ...sample.status, ...patch },
    });
    for (const bad of [-1, 1.5]) {
      for (const field of [
        "activeDeadlineSeconds",
        "backoffLimit",
        "completions",
        "parallelism",
        "ttlSecondsAfterFinished",
      ]) {
        const failure = yield* Effect.flip(
          decodeJob(withSpec({ [field]: bad }))
        );
        assert.equal(failure._tag, "KubernetesError");
        assert.equal(failure.kind, "decode");
      }
      for (const field of ["active", "failed", "succeeded"]) {
        const failure = yield* Effect.flip(
          decodeJob(withStatus({ [field]: bad }))
        );
        assert.equal(failure.kind, "decode");
      }
    }
    for (const [type, status] of [
      ["Done", "True"],
      ["Complete", "Completed"],
    ]) {
      const failure = yield* Effect.exit(
        decodeJob(
          withStatus({
            conditions: [
              {
                lastTransitionTime: "2026-12-09T00:47:31Z",
                message: "Job finished",
                reason: "Done",
                status,
                type,
              },
            ],
          })
        )
      );
      assert.isTrue(Exit.isFailure(failure), `condition ${type}/${status}`);
    }
    const mode = yield* Effect.exit(
      decodeJob(withSpec({ completionMode: "Parallel" }))
    );
    assert.isTrue(Exit.isFailure(mode), "an unknown completion mode");
    const malformed = yield* Effect.exit(decodeJob({ metadata: { name: 7 } }));
    assert.isTrue(Exit.isFailure(malformed), "a non-Job object");
  })
);

it.effect("the job kind is registered for the generic watch", () =>
  Effect.sync(() => {
    assert.include(registeredKinds(), "jobs");
    assert.equal(kindFor("jobs")?.path, "/apis/batch/v1/jobs");
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });
const watchLine = (type: string, object: unknown): string =>
  JSON.stringify({ type, object });

// Not a Job: the watch and the snapshot must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };
const orchestrator = jobJson("factory-orchestrator-29321400");
const worker = jobJson("factory-issue-53-1796776267");

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // Each attempt is one list then one watch, and the shared helper keys
      // its script by connection index: list bodies sit at even slots and
      // watch groups at odd ones.
      api.lists.push(
        { body: listBody([orchestrator], "1"), status: 200 },
        { body: listBody([orchestrator], "1"), status: 200 },
        { body: listBody([orchestrator, worker, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", worker),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", orchestrator),
          watchLine("DELETED", worker),
        ],
        [],
        []
      );
      const endpoint: Endpoint = {
        base: `http://127.0.0.1:${api.port}`,
        mode: "override",
        staticToken: "",
        tokenFile: null,
      };
      const client = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const events = yield* Effect.withLogger(
        Stream.runCollect(
          Stream.take(
            Stream.provideService(
              watchKind(client, endpoint, jobSpec),
              FileSystem.FileSystem,
              fs
            ),
            5
          )
        ),
        collector
      );
      const collected = [...events];
      assert.deepEqual(
        collected.map((event) => event.type),
        ["SYNC", "ADDED", "MODIFIED", "DELETED", "SYNC"]
      );
      const resync = collected.at(-1);
      assert.deepEqual(
        resync?.type === "SYNC" ? resync.values.map((value) => value.name) : [],
        ["factory-orchestrator-29321400", "factory-issue-53-1796776267"]
      );
      assert.isTrue(
        warnings.some((line) => line.includes("skipping an undecodable object"))
      );
      yield* api.close;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
      )
    );
  },
  15_000
);
