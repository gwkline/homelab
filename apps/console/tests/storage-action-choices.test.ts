import type { BackupStatus } from "@homelab/api/actions";
import type { StorageVolume, StorageTrends } from "@homelab/api/storage";
import { assert, describe, it } from "vitest";

import {
  backupActions,
  pvcActions,
} from "../web/src/storage/storage-action-choices.ts";
import { capacityTrendOf } from "../web/src/storage/volume-history.ts";

const cron = { name: "pg-backup", namespace: "database", uid: "backup-cron" };
const claim = { ...cron, uid: "backup-claim" };
const status: BackupStatus = {
  activeBackup: null,
  activeCleanup: null,
  activeDrill: null,
  freshness: "unknown",
  lastDrill: null,
  lastSuccess: null,
  schedule: "30 2 * * *",
  target: cron,
};
const observed = (value: number) => ({ _tag: "observed", value }) as const;

describe("Storage controls", () => {
  it("uses live UIDs and gives a whole-Gi increase only for expandable volumes", () => {
    assert.deepEqual(
      backupActions(status).map((item) => item.target),
      [cron, cron]
    );
    assert.isEmpty(backupActions({ ...status, activeBackup: "running" }));
    assert.isEmpty(backupActions(null));
    const volume = {
      canCleanup: true,
      canExpand: true,
      requestedBytes: 5.5 * 1_073_741_824,
      requestedStorage: "5632Mi",
      target: claim,
    };
    assert.deepEqual(pvcActions(volume, status), [
      { _tag: "ExpandPvc", confirmation: true, storageGi: 6, target: claim },
      { _tag: "CleanupPvc", confirmation: true, target: claim },
    ]);
    assert.isEmpty(
      pvcActions(
        { ...volume, canExpand: false },
        { ...status, activeDrill: "running" }
      )
    );
    assert.isEmpty(pvcActions(null, status));
  });

  it("projects the selected machine's reported free bytes, and reports insufficient evidence", () => {
    const day = 86_400_000;
    const volume: StorageVolume = {
      claim: claim.name,
      namespace: claim.namespace,
      observations: [
        {
          available: observed(900),
          capacity: observed(3000),
          growthBytes24h: observed(250),
          lastObservedAt: observed(day / 1000),
          node: "server",
          used: observed(1500),
        },
      ],
    };
    const trends: StorageTrends = {
      queriedAt: "2026-12-20T00:00:00Z",
      range: "24h",
      series: [
        {
          claim: claim.name,
          namespace: claim.namespace,
          node: "server",
          points: [
            { at: 0, value: 1200 },
            { at: day, value: 1500 },
          ],
        },
      ],
      state: "available",
    };
    assert.deepEqual(capacityTrendOf(volume, trends, "server"), {
      bytesPerDay: 300,
      daysToFull: 3,
      node: "server",
    });
    assert.isNull(capacityTrendOf(volume, trends, "other"));
    assert.isNull(capacityTrendOf(volume, null, "server"));
    assert.isNull(capacityTrendOf(volume, { ...trends, series: [] }));
    assert.isNull(
      capacityTrendOf({ ...volume, observations: [] }, trends, "server")
        ?.daysToFull
    );
  });
});
