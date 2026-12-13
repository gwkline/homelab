// The CronJob kind against its decoder and the generic watch: the wire
// objects are CronJobs, so add, modify, delete and resync all run through
// this kind's own decoder, with a bad object skipped and logged.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { CronJob } from "@homelab/domain/cronjob";
import type { Endpoint } from "@homelab/k8s/endpoint";
import {
  Effect,
  Exit,
  FileSystem,
  Layer,
  Logger,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { cronJobSpec, decodeCronJob } from "../src/kinds/cronjob.ts";
import { kindFor, registeredKinds } from "../src/registry.ts";
import { watchKind } from "../src/watch-kind.ts";
import { startFakeApi } from "./fake-api.ts";

const fullCronJob = (name: string) => ({
  metadata: {
    annotations: { "batch.gwkline.io/reason": "fixture" },
    creationTimestamp: "2026-11-01T09:00:00Z",
    generation: 4,
    labels: { "factory.gwkline.io/component": name },
    name,
    namespace: "sandbox",
  },
  spec: {
    concurrencyPolicy: "Replace",
    failedJobsHistoryLimit: 2,
    jobTemplate: {
      metadata: {
        annotations: { "batch.gwkline.io/reason": "fixture" },
        labels: { "factory.gwkline.io/profile": name },
      },
      spec: {
        activeDeadlineSeconds: 600,
        backoffLimit: 1,
        completionMode: "Indexed",
        completions: 2,
        parallelism: 1,
        podFailurePolicy: {
          rules: [
            {
              action: "FailJob",
              onExitCodes: { operator: "In", values: [1, 2] },
            },
          ],
        },
        podReplacementPolicy: "Failed",
        suspend: false,
        template: {
          metadata: { labels: { "factory.gwkline.io/profile": name } },
          spec: {
            containers: [
              {
                args: ["--once"],
                command: ["node", "worker.js"],
                env: [
                  { name: "FACTORY_REPO", value: "gwkline/homelab" },
                  { name: "FACTORY_SINCE" },
                ],
                image: `ghcr.io/gwkline/homelab/${name}:latest`,
                name,
              },
            ],
            initContainers: [{ image: "busybox:1.36", name: "clone" }],
            nodeName: "agent-1",
            priorityClassName: "homelab-batch",
            restartPolicy: "OnFailure",
            serviceAccountName: name,
          },
        },
        ttlSecondsAfterFinished: 3600,
      },
    },
    schedule: "*/10 * * * *",
    startingDeadlineSeconds: 120,
    successfulJobsHistoryLimit: 2,
    suspend: false,
    timeZone: "Etc/UTC",
  },
  status: {
    active: [{ kind: "Job", name: `${name}-29384`, namespace: "sandbox" }],
    lastScheduleTime: "2026-12-08T10:30:00Z",
    lastSuccessfulTime: "2026-12-08T10:20:52Z",
  },
});
const withJobSpec = (jobSpec: Record<string, unknown>) => {
  const sample = fullCronJob("bad");
  return {
    ...sample,
    spec: {
      ...sample.spec,
      jobTemplate: { spec: { ...sample.spec.jobTemplate.spec, ...jobSpec } },
    },
  };
};
const withTemplateSpec = (templateSpec: Record<string, unknown>) => {
  const sample = fullCronJob("bad");
  const { spec } = sample.spec.jobTemplate;
  return {
    ...sample,
    spec: {
      ...sample.spec,
      jobTemplate: {
        spec: {
          ...spec,
          template: { spec: { ...spec.template.spec, ...templateSpec } },
        },
      },
    },
  };
};

it.effect("a full CronJob decodes every domain field and encodes back", () =>
  Effect.gen(function* () {
    const sample = fullCronJob("factory-collector");
    const decoded = yield* decodeCronJob({
      apiVersion: "batch/v1",
      kind: "CronJob",
      ...sample,
      metadata: { ...sample.metadata, uid: "uid-ignored" },
    });
    assert.deepEqual<unknown>(decoded, sample);
    const encoded = yield* Schema.encodeEffect(CronJob)(decoded);
    assert.deepEqual<unknown>(encoded, sample);
    assert.notProperty(decoded.metadata, "uid");
    assert.include(registeredKinds(), "cronjobs");
    assert.equal(kindFor("cronjobs"), cronJobSpec);
  })
);

it.effect(
  "omitted readings stay absent, never becoming a zero or default",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeCronJob({
        metadata: {
          creationTimestamp: "2026-11-01T09:00:00Z",
          name: "fresh",
          namespace: "sandbox",
        },
        spec: {
          jobTemplate: {
            spec: {
              template: {
                spec: {
                  containers: [{ name: "worker" }],
                  restartPolicy: "Never",
                },
              },
            },
          },
          schedule: "5 * * * *",
        },
      });
      assert.isUndefined(decoded.status);
      assert.isUndefined(decoded.spec.concurrencyPolicy);
      assert.isUndefined(decoded.spec.suspend);
      assert.isUndefined(decoded.spec.timeZone);
      assert.isUndefined(decoded.spec.startingDeadlineSeconds);
      assert.isUndefined(decoded.spec.failedJobsHistoryLimit);
      assert.isUndefined(decoded.spec.successfulJobsHistoryLimit);
      assert.isUndefined(decoded.metadata.annotations);
      assert.isUndefined(decoded.metadata.generation);
      assert.isUndefined(decoded.spec.jobTemplate.metadata);
      assert.isUndefined(decoded.spec.jobTemplate.spec.backoffLimit);
    })
);

it.effect("an impossible count or an unknown literal is a typed issue", () =>
  Effect.gen(function* () {
    const sample = fullCronJob("bad");
    const replaceSpec = (patch: Record<string, unknown>) => ({
      ...sample,
      spec: { ...sample.spec, ...patch },
    });
    for (const patch of [
      { startingDeadlineSeconds: -1 },
      { failedJobsHistoryLimit: 1.5 },
      { successfulJobsHistoryLimit: -1 },
    ]) {
      const failure = yield* Effect.flip(decodeCronJob(replaceSpec(patch)));
      assert.equal(failure._tag, "KubernetesError", Object.keys(patch)[0]);
      assert.equal(failure.kind, "decode", Object.keys(patch)[0]);
    }
    for (const input of [
      replaceSpec({ concurrencyPolicy: "Sometimes" }),
      withJobSpec({ completionMode: "Parallel" }),
      withJobSpec({ podReplacementPolicy: "Sometimes" }),
      withJobSpec({ podFailurePolicy: { rules: [{ action: "Retry" }] } }),
      withTemplateSpec({ restartPolicy: "Sometimes" }),
      { metadata: { name: 7 } },
    ]) {
      const exit = yield* Effect.exit(decodeCronJob(input));
      assert.isTrue(Exit.isFailure(exit));
    }
  })
);

const listBody = (items: readonly unknown[], resourceVersion: string): string =>
  JSON.stringify({ metadata: { resourceVersion }, items });

const watchLine = (
  type: "ADDED" | "MODIFIED" | "DELETED",
  object: unknown
): string => JSON.stringify({ type, object });

// Not a CronJob: the snapshot and the watch must skip it and keep going.
const MALFORMED = { metadata: { name: 7 } };

it.live(
  "the watch carries add, modify, delete and resync, skipping a bad object",
  () => {
    const warnings: string[] = [];
    const collector = Logger.make(({ message }) => {
      warnings.push(String(message));
    });
    const collect = fullCronJob("factory-collector");
    const medic = fullCronJob("factory-medic");

    return Effect.gen(function* () {
      const api = yield* startFakeApi();
      // The shared fake keys both list bodies and watch groups by the
      // connection index: list, watch, list, watch, and so on.
      api.lists.push(
        { body: listBody([collect], "1"), status: 200 },
        { body: listBody([collect], "1"), status: 200 },
        { body: listBody([collect, medic, MALFORMED], "2"), status: 200 }
      );
      api.watches.push(
        [],
        [
          watchLine("ADDED", medic),
          watchLine("ADDED", MALFORMED),
          watchLine("MODIFIED", collect),
          watchLine("DELETED", medic),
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
              watchKind(client, endpoint, cronJobSpec),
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
        resync?.type === "SYNC"
          ? resync.values.map((value) => value.metadata.name)
          : [],
        ["factory-collector", "factory-medic"]
      );
      assert.isTrue(
        warnings.some((line) =>
          line.includes("skipping an undecodable object")
        ),
        "the malformed object is logged"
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
