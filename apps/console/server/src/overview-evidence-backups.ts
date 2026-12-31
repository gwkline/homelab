import type { OverviewDataset } from "@homelab/api/overview-evidence";
import { Effect } from "effect";

import type { EvidenceInputs } from "./overview-evidence-inputs.ts";
import {
  cronJob,
  disabled,
  job,
  scheduledRun,
  unavailable,
} from "./overview-evidence-run-status.ts";
import type { Run } from "./overview-evidence-run-status.ts";

const workBackupNames = [
  "pvc-backup-data-work-t3code-ssd",
  "pvc-backup-t3state-work-t3code-ssd",
  "pvc-backup-t3state-work-t3code-0",
  "pvc-backup-data-work-t3code-desktop",
  "pvc-backup-t3state-work-t3code-desktop",
];

export const backupSchedules = {
  agents: ["executor-backup"],
  backup: ["nas-backup", "nas-backup-verify", "nas-restore-drill"],
  database: ["pg-backup", "pg-restore-drill"],
  photos: ["photos-backup", "photos-restore-drill"],
  work: [...workBackupNames, "pvc-backup-verify"],
} as const;

type Namespace = keyof typeof backupSchedules;

const backupNamespaces: readonly Namespace[] = [
  "agents",
  "backup",
  "database",
  "photos",
  "work",
];
const dataset = (
  base: OverviewDataset,
  cadenceHours: number,
  backup: Run,
  restore: Run
): OverviewDataset => ({
  ...base,
  backup: {
    lastCompletedAt: backup.at,
    note: backup.note,
    state: backup.state,
  },
  cadenceHours,
  restore: {
    lastVerifiedAt: restore.at,
    note: restore.note,
    state: restore.state === "ok" ? "verified" : restore.state,
  },
});

type ReadRun = (
  ns: Namespace,
  name: string,
  cadence: number,
  note: string,
  optIn?: boolean
) => Run;
const summarizeDataset = (
  item: OverviewDataset,
  run: ReadRun
): OverviewDataset => {
  switch (item.id) {
    case "nas": {
      const backup = run(
        "backup",
        "nas-backup",
        168,
        "Backup job completed; artifact not independently inspected."
      );
      const verify = run(
        "backup",
        "nas-backup-verify",
        744,
        "Repository sample check completed."
      );
      const restore = run(
        "backup",
        "nas-restore-drill",
        168,
        "A sample file was restored from offsite; full NAS recovery is not verified."
      );
      return dataset(
        item,
        168,
        {
          ...backup,
          note:
            verify.state === "ok"
              ? backup.note
              : [
                  backup.note,
                  "Monthly repository verification is not confirmed.",
                ]
                  .filter(Boolean)
                  .join(" "),
        },
        restore
      );
    }
    case "photos": {
      return dataset(
        item,
        24,
        run(
          "photos",
          "photos-backup",
          24,
          "Pilot backup job completed; artifact not independently inspected.",
          true
        ),
        run(
          "photos",
          "photos-restore-drill",
          168,
          "Database restored and a media sample checked; full pilot recovery is not verified.",
          true
        )
      );
    }
    case "postgres": {
      return dataset(
        item,
        24,
        run(
          "database",
          "pg-backup",
          24,
          "Logical dump and offsite copy job completed; artifact not independently inspected."
        ),
        run(
          "database",
          "pg-restore-drill",
          24,
          "Logical dump restored offsite into scratch Postgres; roles and PITR are not covered."
        )
      );
    }
    case "executor": {
      return dataset(
        item,
        24,
        run(
          "agents",
          "executor-backup",
          24,
          "Backup job completed; artifact not independently inspected."
        ),
        disabled(
          "No automated drill. Verify restored PGlite and OAuth on an isolated instance."
        )
      );
    }
    default: {
      const runs = workBackupNames.map((name) => run("work", name, 24, ""));
      const repository = run("work", "pvc-backup-verify", 168, "");
      const problem = (
        [
          "unavailable",
          "failed",
          "overdue",
          "suspended-template",
          "never",
        ] as const
      )
        .map((state) => runs.find((entry) => entry.state === state))
        .find((entry) => entry !== undefined);
      const [oldest] = runs
        .map(({ at }) => at)
        .filter((at) => at !== null)
        .toSorted();
      return dataset(
        item,
        24,
        problem
          ? {
              ...problem,
              at: runs.every(({ at }) => at !== null) ? (oldest ?? null) : null,
            }
          : {
              at: oldest ?? null,
              note: "All five claim backup jobs completed; artifacts not independently inspected.",
              state: "ok",
            },
        disabled(
          repository.state === "ok"
            ? "Rotating repository check passed; rehearse Work T3 application recovery."
            : "Repository check is not confirmed; then rehearse Work T3 application recovery."
        )
      );
    }
  }
};

export const collectBackups = (
  input: EvidenceInputs,
  base: readonly OverviewDataset[],
  now: number
) =>
  Effect.gen(function* () {
    const namespaces = yield* Effect.forEach(
      backupNamespaces,
      (namespace) =>
        Effect.gen(function* () {
          const jobs = yield* Effect.result(input.jobs(namespace, job));
          const schedules = yield* Effect.forEach(
            backupSchedules[namespace],
            (name) =>
              Effect.map(
                Effect.result(
                  input.get(
                    `/apis/batch/v1/namespaces/${namespace}/cronjobs/${name}`,
                    cronJob
                  )
                ),
                (result) => [name, result] as const
              ),
            { concurrency: 5 }
          );
          return [namespace, { jobs, schedules: new Map(schedules) }] as const;
        }),
      { concurrency: "unbounded" }
    );
    const reads = new Map(namespaces);
    const run = (
      ns: Namespace,
      name: string,
      cadence: number,
      note: string,
      optIn = false
    ): Run => {
      const result = reads.get(ns);
      const schedule = result?.schedules.get(name);
      if (schedule?._tag === "Failure" && schedule.failure === "absent") {
        return optIn
          ? disabled("Opt-in schedule is not installed.")
          : {
              ...unavailable,
              note: "Expected schedule is absent; check its rollout.",
            };
      }
      if (schedule?._tag !== "Success" || result?.jobs._tag !== "Success") {
        return unavailable;
      }
      const state = scheduledRun(
        schedule.success,
        result.jobs.success,
        cadence,
        now,
        name === "nas-backup"
      );
      return state.state === "ok"
        ? { ...state, note: state.note ?? note }
        : state;
    };
    const datasets = base.map((item) => summarizeDataset(item, run));
    // NAS and Photos are installed separately; missing access to either
    // cannot make the other datasets unavailable.
    const failures = new Set(
      namespaces
        .filter(
          ([namespace]) => namespace !== "photos" && namespace !== "backup"
        )
        .flatMap(([, { jobs, schedules }]) =>
          [jobs, ...schedules.values()].flatMap((result) =>
            result._tag === "Failure" ? [result.failure] : []
          )
        )
    );
    if (failures.has("denied")) {
      return { datasets, status: "denied" } as const;
    }
    const status = failures.has("unavailable") ? "unavailable" : "live";
    return { datasets, status } as const;
  });
