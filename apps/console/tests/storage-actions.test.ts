import { it } from "@effect/vitest";
import { isConfirmed, isEligible } from "@homelab/api/action-policy";
import type { ConsoleAction } from "@homelab/api/actions";
import { DateTime, Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { assert, describe } from "vitest";

import { mutate } from "../server/src/action-kube.ts";
import {
  getBackupStatus,
  getPvcStatus,
} from "../server/src/storage-action-kube.ts";

const at = "2026-12-20T02:30:00.000Z";
const now = DateTime.toEpochMillis(DateTime.makeUnsafe(at));
const cron = { name: "pg-backup", namespace: "database", uid: "cron-uid" };
const claim = { ...cron, uid: "claim-uid" };
const id = "00000000-0000-4000-8000-000000000000";
const template = {
  template: { spec: { automountServiceAccountToken: false } },
};
const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const fixture = ({
  allowVolumeExpansion = false,
  items = [],
  lastSuccessfulTime,
}: {
  allowVolumeExpansion?: boolean;
  items?: unknown[];
  lastSuccessfulTime?: string;
} = {}) => {
  const writes: { body: unknown; path: string }[] = [];
  const send: Parameters<typeof mutate>[0] = (request) =>
    Effect.gen(function* () {
      let value: unknown;
      if (request.method !== "GET" && request.body._tag === "Uint8Array") {
        writes.push({
          body: yield* decodeJson(
            new TextDecoder().decode(request.body.body)
          ).pipe(Effect.orDie),
          path: request.url,
        });
        value = {};
      } else if (request.url.endsWith("/jobs")) {
        value = { items, metadata: {} };
      } else if (request.url.includes("/cronjobs/")) {
        value = {
          metadata: { resourceVersion: "1", uid: cron.uid },
          spec: { jobTemplate: { spec: template }, schedule: "30 2 * * *" },
          status: { lastSuccessfulTime },
        };
      } else if (request.url.includes("/storageclasses/")) {
        value = { allowVolumeExpansion };
      } else {
        value = {
          metadata: { resourceVersion: "7", uid: claim.uid },
          spec: {
            resources: { requests: { storage: "5120Mi" } },
            storageClassName: "test",
          },
          status: { phase: "Bound" },
        };
      }
      return HttpClientResponse.fromWeb(request, Response.json(value));
    });
  return { send, writes };
};

describe("Backup and volume actions", () => {
  it("only acts on the designated backup resources and requires typing for cleanup", () => {
    const cleanup: ConsoleAction = {
      _tag: "CleanupPvc",
      confirmation: true,
      target: claim,
    };
    assert.isTrue(isEligible(cleanup));
    assert.isFalse(
      isEligible({ ...cleanup, target: { ...claim, namespace: "sandbox" } })
    );
    assert.isFalse(isConfirmed(cleanup));
    assert.isTrue(isConfirmed({ ...cleanup, confirmation: claim.name }));
  });

  it.effect(
    "reports missing, overdue and fresh evidence and the latest drill result",
    () =>
      Effect.gen(function* () {
        const empty = yield* getBackupStatus(fixture().send, now);
        assert.strictEqual(empty.freshness, "unknown");
        assert.isNull(empty.lastDrill);
        const overdue = yield* getBackupStatus(
          fixture({ lastSuccessfulTime: at }).send,
          now + 48 * 3_600_000
        );
        assert.strictEqual(overdue.freshness, "overdue");
        const { send } = fixture({
          items: [
            {
              metadata: { creationTimestamp: at, name: "pg-backup-now-ok" },
              status: { completionTime: at },
            },
            {
              metadata: { creationTimestamp: at, name: "pg-restore-drill-old" },
              status: {
                conditions: [
                  { lastTransitionTime: at, status: "True", type: "Failed" },
                ],
              },
            },
            {
              metadata: {
                creationTimestamp: at,
                name: "pg-restore-drill-active",
              },
            },
          ],
        });
        const status = yield* getBackupStatus(send, now);
        assert.strictEqual(status.freshness, "fresh");
        assert.strictEqual(status.lastSuccess, at);
        assert.strictEqual(status.activeDrill, "pg-restore-drill-active");
        assert.deepEqual(status.lastDrill, {
          at,
          name: "pg-restore-drill-old",
          outcome: "failed",
        });
      })
  );

  it.effect(
    "creates only the requested vetted Job template and refuses overlapping work",
    () =>
      Effect.gen(function* () {
        const { send, writes } = fixture();
        yield* mutate(
          send,
          { _tag: "TriggerBackup", confirmation: true, target: cron },
          at,
          id
        );
        yield* mutate(
          send,
          { _tag: "RunRestoreDrill", confirmation: true, target: cron },
          at,
          id
        );
        yield* mutate(
          send,
          { _tag: "CleanupPvc", confirmation: claim.name, target: claim },
          at,
          id
        );
        assert.deepEqual(
          writes,
          [
            ["pg-backup-now-", "pg-backup"],
            ["pg-restore-drill-", "pg-restore-drill"],
            ["pg-backup-cleanup-", "pg-backup-cleanup"],
          ].map(([prefix, templateName]) => ({
            body: {
              apiVersion: "batch/v1",
              kind: "Job",
              metadata: {
                labels: { "homelab.gwkline.io/storage-action": templateName },
                name: `${prefix}${id}`,
                namespace: "database",
              },
              spec: template,
            },
            path: "/apis/batch/v1/namespaces/database/jobs",
          }))
        );
        const active = fixture({
          items: [
            {
              metadata: { creationTimestamp: at, name: "pg-backup-now-active" },
            },
          ],
        });
        const denied = yield* Effect.flip(
          mutate(
            active.send,
            { _tag: "RunRestoreDrill", confirmation: true, target: cron },
            at,
            id
          )
        );
        assert.strictEqual(denied.code, "not-eligible");
        assert.isEmpty(active.writes);
      })
  );

  it.effect(
    "expands only a live matching UID on an expandable claim and never shrinks",
    () =>
      Effect.gen(function* () {
        const live = fixture({ allowVolumeExpansion: true });
        assert.strictEqual(
          (yield* getPvcStatus(live.send, claim))?.requestedBytes,
          5 * 1_073_741_824
        );
        assert.isNull(
          yield* getPvcStatus(live.send, { ...claim, name: "some-other-claim" })
        );
        const action = {
          _tag: "ExpandPvc",
          confirmation: true,
          storageGi: 6,
          target: claim,
        } as const;
        const stale = yield* Effect.flip(
          mutate(live.send, { ...action, target: cron }, at, id)
        );
        const same = yield* Effect.flip(
          mutate(live.send, { ...action, storageGi: 5 }, at, id)
        );
        const unsupported = yield* Effect.flip(
          mutate(fixture().send, action, at, id)
        );
        assert.strictEqual(stale.code, "conflict");
        assert.strictEqual(same.code, "not-eligible");
        assert.strictEqual(unsupported.code, "not-eligible");
        assert.isEmpty(live.writes);
        yield* mutate(live.send, action, at, id);
        assert.deepEqual(live.writes, [
          {
            body: {
              metadata: { resourceVersion: "7" },
              spec: { resources: { requests: { storage: "6Gi" } } },
            },
            path: "/api/v1/namespaces/database/persistentvolumeclaims/pg-backup",
          },
        ]);
      })
  );
});
