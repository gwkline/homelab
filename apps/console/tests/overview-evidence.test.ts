import { assert, describe, it } from "@effect/vitest";

import { datasetsFrom } from "../server/src/overview-datasets.ts";
import { deployFrom } from "../server/src/overview-deploy.ts";
import { evictionCause, workFrom } from "../server/src/overview-work.ts";

const gib = 1024 ** 3;
const now = 1_770_724_800_000;

const cron = (
  namespace: string,
  name: string,
  lastSuccessfulTime?: string,
  suspend = false
) => ({
  metadata: { name, namespace },
  spec: { suspend },
  status: lastSuccessfulTime ? { lastSuccessfulTime } : {},
});

const job = (
  namespace: string,
  owner: string,
  type: "Complete" | "Failed",
  at: string
) => ({
  metadata: {
    name: `${owner}-1`,
    namespace,
    ownerReferences: [{ kind: "CronJob", name: owner }],
  },
  status: {
    conditions: [{ lastTransitionTime: at, status: "True", type }],
  },
});

const named = (datasets: ReturnType<typeof datasetsFrom>, name: string) =>
  datasets.find((dataset) => dataset.name === name);

describe("protected datasets", () => {
  it("reports every source as unavailable when schedules cannot be read", () => {
    for (const dataset of datasetsFrom(null, null, now)) {
      assert.strictEqual(dataset.backup.state, "unavailable", dataset.name);
    }
  });

  it("keeps a schedule time without claiming health when Jobs are denied", () => {
    const postgres = named(
      datasetsFrom(
        [cron("database", "pg-backup", "2026-02-10T03:00:00Z")],
        null,
        now
      ),
      "Postgres"
    );
    assert.deepEqual(postgres?.backup, {
      lastSuccessAt: "2026-02-10T03:00:00.000Z",
      state: "unavailable",
    });
  });

  it("separates suspended template, disabled, never and overdue", () => {
    const datasets = datasetsFrom(
      [
        cron("photos", "photos-backup", "2026-02-10T03:00:00Z", true),
        cron("photos", "photos-restore-drill", undefined, true),
        cron("database", "pg-backup", "2026-02-01T03:00:00Z"),
        cron("backup", "nas-backup"),
      ],
      [],
      now
    );
    assert.strictEqual(named(datasets, "Photos")?.backup.state, "template");
    assert.strictEqual(named(datasets, "Photos")?.restore.state, "disabled");
    assert.strictEqual(named(datasets, "Postgres")?.backup.state, "overdue");
    assert.strictEqual(named(datasets, "NAS")?.backup.state, "never");
    assert.strictEqual(
      named(datasets, "Executor")?.backup.state,
      "not-configured"
    );
  });

  it("does not treat an unfinished run as success, and a later failure wins", () => {
    const running = {
      metadata: job("agents", "executor-backup", "Complete", "").metadata,
      status: {},
    };
    const unfinished = datasetsFrom(
      [cron("agents", "executor-backup")],
      [running],
      now
    );
    assert.strictEqual(named(unfinished, "Executor")?.backup.state, "never");
    const failed = datasetsFrom(
      [cron("agents", "executor-backup", "2026-02-09T03:00:00Z")],
      [job("agents", "executor-backup", "Failed", "2026-02-10T03:00:00Z")],
      now
    );
    assert.strictEqual(named(failed, "Executor")?.backup.state, "failed");
  });

  it("counts a Console-started Job through its action label", () => {
    const { metadata, status } = job(
      "database",
      "pg-restore-drill",
      "Complete",
      "2026-02-10T03:00:00Z"
    );
    const postgres = named(
      datasetsFrom(
        [cron("database", "pg-restore-drill")],
        [
          {
            metadata: {
              labels: {
                "homelab.gwkline.io/storage-action": "pg-restore-drill",
              },
              name: "pg-restore-drill-abc",
              namespace: metadata.namespace,
            },
            status,
          },
        ],
        now
      ),
      "Postgres"
    );
    assert.strictEqual(
      postgres?.restore?.lastSuccessAt,
      "2026-02-10T03:00:00.000Z"
    );
  });

  it("is only as fresh as the oldest Work volume", () => {
    const work = named(
      datasetsFrom(
        [
          cron(
            "work",
            "pvc-backup-data-work-t3code-ssd",
            "2026-02-10T03:00:00Z"
          ),
          cron("work", "pvc-backup-t3state-work-t3code-ssd"),
        ],
        [],
        now
      ),
      "Work T3"
    );
    assert.deepEqual(work?.backup, { lastSuccessAt: null, state: "never" });
    assert.strictEqual(work?.restoreKind, "none");
  });
});

describe("Work T3 capacity", () => {
  const sets = [
    {
      metadata: { name: "work-t3code" },
      spec: {
        template: {
          spec: {
            containers: [
              {
                env: [{ name: "WORK_GUARD_START_GIB", value: "25" }],
                name: "work-t3code",
                resources: { limits: { "ephemeral-storage": "16Gi" } },
              },
            ],
          },
        },
      },
    },
  ];

  it("never sums co-located claims and keeps local storage separate", () => {
    const work = workFrom(
      {
        available: [
          { labels: {}, value: 45.5 * gib },
          { labels: {}, value: 45.5 * gib },
        ],
        ephemeralUsed: [{ value: 17 * gib }],
        observedAt: [{ value: now / 1000 }],
      },
      sets,
      [
        {
          metadata: { name: "work-t3code-0" },
          status: {
            message:
              "Pod ephemeral local storage usage exceeds the total limit of containers 16Gi.",
            reason: "Evicted",
            startTime: "2026-02-10T11:00:00Z",
          },
        },
      ],
      []
    );
    assert.strictEqual(
      (work.sharedAvailableBytes ?? 0) - (work.buildStartBytes ?? 0),
      20.5 * gib
    );
    assert.strictEqual(work.ephemeralUsedBytes, 17 * gib);
    assert.strictEqual(work.ephemeralLimitBytes, 16 * gib);
    assert.strictEqual(work.eviction?.cause, "local-storage-limit");
  });

  it("leaves unread sources unknown instead of zero", () => {
    const work = workFrom(null, null, null, []);
    assert.strictEqual(work.sharedAvailableBytes, null);
    assert.strictEqual(work.buildStartBytes, null);
    assert.isFalse(work.evictionChecked);
  });

  it("classifies node pressure apart from the pod limit", () => {
    assert.strictEqual(
      evictionCause("The node was low on resource: ephemeral-storage."),
      "node-disk-pressure"
    );
  });
});

describe("deploy evidence", () => {
  it("reports the restored revision after a confirmed rollback", () => {
    const workload = (revision: string, good: string) => ({
      metadata: {
        annotations: {
          "deployer.homelab/history": JSON.stringify({
            good: { revision: good },
          }),
          "deployer.homelab/revision": revision,
          "deployer.homelab/synced-revision": "b".repeat(40),
        },
        name: "console",
      },
    });
    const restored = "a".repeat(40);
    assert.deepEqual(
      deployFrom([workload(restored, restored)], null).deployed,
      [{ revision: restored, workloads: 1 }]
    );
    assert.deepEqual(
      deployFrom([workload("c".repeat(40), restored)], null).deployed,
      [{ revision: "b".repeat(40), workloads: 1 }]
    );
  });

  it("reports eligible and deployed separately, without inferring one from the other", () => {
    const deploy = deployFrom(
      [
        {
          metadata: {
            annotations: { "deployer.homelab/synced-revision": "aaaaaaa" },
            name: "console",
          },
        },
      ],
      {
        metadata: {
          annotations: {
            "deployer.homelab/pass": JSON.stringify({
              checked: "2026-02-10T11:59:00Z",
              deferred: ["agents/statefulset/t3code-desktop", "not a name!"],
              eligible: "b".repeat(40),
              status: "done",
            }),
          },
        },
      }
    );
    assert.deepEqual(deploy.deployed, [{ revision: "aaaaaaa", workloads: 1 }]);
    assert.strictEqual(deploy.eligible, "b".repeat(40));
    assert.deepEqual(deploy.deferred, ["agents/statefulset/t3code-desktop"]);
    assert.isNull(deploy.manualRollback);
  });

  it("is unknown when the record is denied", () => {
    const deploy = deployFrom(null, null);
    assert.isNull(deploy.deployed);
    assert.isNull(deploy.deferred);
    assert.isNull(deploy.outcome);
  });
});
