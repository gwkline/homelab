import { describe, expect, it } from "vitest";

import { evaluateNasBackupDrift } from "../src/nas-backup-drift.ts";
import {
  backupScript,
  backupSpec,
  healthyNasSchedules,
  renderedNasSchedules,
  schedule,
} from "./nas-backup-fixture.ts";

const nowMs = Date.parse("2026-12-28T12:00:00Z");
const recent = "2026-12-24T03:32:00Z";
const healthy = healthyNasSchedules(recent);
const job = (
  parent: string,
  seconds: number,
  conditions: readonly {
    type: string;
    status: string;
    lastTransitionTime?: string;
  }[] = [],
  ownerUid = `fixture-uid-${parent}`
) => ({
  metadata: {
    name: `${parent}-fixture-job`,
    namespace: "backup",
    ownerReferences: [{ kind: "CronJob", name: parent, uid: ownerUid }],
    uid: "fixture-job-uid",
  },
  spec: backupSpec(seconds, parent === "nas-backup" ? backupScript : undefined),
  status: { conditions },
});
const list = (items: readonly unknown[]) => JSON.stringify({ items });
const fixture = (cronJobs: readonly unknown[], jobs: readonly unknown[] = []) =>
  evaluateNasBackupDrift({
    cronJobsJson: list(cronJobs),
    jobsJson: list(jobs),
    nowMs,
    renderedYaml: renderedNasSchedules,
  });
const failures = (results: ReturnType<typeof fixture>) =>
  results.filter(({ level }) => level === "bad").map(({ message }) => message);

describe("NAS backup drift", () => {
  it("detects live six-hour seed and child deadlines and the missing drill, without exposing input", () => {
    const child = job("nas-backup", 21_600, [], "old-owner-uid");
    const results = fixture(
      [schedule("nas-backup", 21_600, undefined, [child.metadata]), healthy[1]],
      [
        {
          ...child,
          spec: backupSpec(
            21_600,
            `${backupScript}export FIXTURE_TOKEN=fixture-credential\necho fixture-library-content`
          ),
        },
      ]
    );

    expect(failures(results)).toEqual([
      "backup/nas-backup template: suspend=false, activeDeadlineSeconds=21600s (rendered suspend=false, 86400s)",
      "backup/nas-backup active child Job activeDeadlineSeconds=21600s (rendered 86400s); editing the CronJob template does not change a running child",
      "backup/nas-restore-drill: live CronJob missing; independent restore evidence missing",
    ]);
    const output = results.map(({ message }) => message).join("\n");
    expect(output).toContain(
      "4000 KiB/s × 21600s = ~82.4 GiB; rendered template: 4000 KiB/s × 86400s = ~329.6 GiB. Raw upload cap ceiling without deduplication or compression; previously uploaded packs may be reusable. Directory size is not upload bytes. Risk, not proof of failure."
    );
    expect(output).toContain("nas-backup last completion: unknown");
    expect(output).toContain(
      "nas-backup-verify template: suspend=false, activeDeadlineSeconds=21600s"
    );
    expect(output).not.toMatch(
      /pvc-backup|fixture-library|fixture-job|fixture-uid|fixture-credential/u
    );
  });

  it("detects the owned non-terminal child still on the old deadline after template correction", () => {
    const results = fixture(
      [schedule("nas-backup", 86_400), ...healthy.slice(1)],
      [job("nas-backup", 21_600)]
    );
    expect(failures(results)).toEqual([
      expect.stringContaining(
        "nas-backup active child Job activeDeadlineSeconds=21600s"
      ),
    ]);
    expect(results).toContainEqual({
      level: "warn",
      message: expect.stringContaining(
        "seed budget risk (active child, no observed success): 4000 KiB/s × 21600s"
      ),
    });
  });

  it("does not accept backup or verify completion in place of a drill", () => {
    expect(failures(fixture(healthy.slice(0, 2)))).toEqual([
      expect.stringContaining("independent restore evidence missing"),
    ]);
    expect(
      failures(
        fixture([...healthy.slice(0, 2), schedule("nas-restore-drill", 3600)])
      )
    ).toEqual([
      "backup/nas-restore-drill independent restore evidence: unknown (no observed successful drill)",
    ]);
  });

  it("fails when the last successful drill is stale", () => {
    const stale = "2026-12-14T11:59:59Z";
    expect(
      failures(
        fixture([
          ...healthy.slice(0, 2),
          schedule("nas-restore-drill", 3600, stale),
        ])
      )
    ).toEqual([expect.stringContaining("older than 14 days")]);
  });

  it("fails for a drill Job that failed after the last success, not for a failed attempt on a running Job", () => {
    const failed = {
      lastTransitionTime: "2026-12-25T06:00:00Z",
      status: "True",
      type: "Failed",
    };
    const drill = job("nas-restore-drill", 3600, [failed]);
    expect(failures(fixture(healthy, [drill]))).toEqual([
      expect.stringContaining(
        "a child Job failed after the last successful drill"
      ),
    ]);
    expect(
      failures(
        fixture(healthy, [{ ...drill, status: { conditions: [], failed: 1 } }])
      )
    ).toEqual([]);
  });

  it("reports independently verified restore evidence and ignores older failures and jobs of replaced CronJobs", () => {
    const results = fixture(healthy, [
      job("nas-restore-drill", 60, [
        {
          lastTransitionTime: "2026-12-23T06:00:00Z",
          status: "True",
          type: "Failed",
        },
      ]),
      job("nas-backup", 60, [], "replaced-cronjob-uid"),
    ]);
    expect(failures(results)).toEqual([]);
    expect(results).toContainEqual({
      level: "ok",
      message:
        "backup/nas-restore-drill independent restore evidence: last successful drill 2026-12-24T03:32:00.000Z (within 14 days)",
    });
  });

  it("flags a suspended drill, even with a recent success", () => {
    const results = fixture([
      ...healthy.slice(0, 2),
      schedule("nas-restore-drill", 3600, recent, [], true),
    ]);
    expect(failures(results)).toEqual([
      expect.stringContaining("suspend=true"),
      expect.stringContaining("drill suspended"),
    ]);
  });

  it("keeps unreadable resources or unobserved completion unknown", () => {
    const results = evaluateNasBackupDrift({
      cronJobsJson: undefined,
      jobsJson: "not a list",
      nowMs,
      renderedYaml: renderedNasSchedules,
    });
    expect(failures(results)).toEqual([
      expect.stringContaining("unknown (could not read live CronJobs)"),
      expect.stringContaining("unknown (could not read live Jobs)"),
    ]);
    expect(results).toHaveLength(2);
    const unobserved = fixture([
      ...healthy.slice(0, 1),
      schedule("nas-backup-verify", 21_600),
      healthy[2],
    ]);
    expect(unobserved).toContainEqual({
      level: "warn",
      message:
        "backup/nas-backup-verify last completion: unknown (no observed successful Job)",
    });
    expect(
      failures(
        fixture(healthy, [
          job("nas-restore-drill", 3600, [{ status: "True", type: "Failed" }]),
        ])
      )
    ).toEqual([
      expect.stringContaining(
        "unknown (cannot rule out a newer failed child Job)"
      ),
    ]);
  });
});
