import { pvcBackupClaims, workVmDrillName } from "../nas-backup/schedules.ts";

export const backupEvaluationMinutes = 1;
export const staleScheduleForMinutes = 15;

export const backupSchedules = [
  ["agents", "executor-backup", 36 * 3600],
  ["database", "pg-backup", 36 * 3600],
  ["database", "pg-restore-drill", 36 * 3600],
  ["backup", "nas-backup", 8 * 86_400],
  ["backup", "nas-restore-drill", 8 * 86_400],
  ["backup", "nas-backup-verify", 35 * 86_400],
  ["work", workVmDrillName, 36 * 3600],
  ...Object.entries(pvcBackupClaims).flatMap(([namespace, claims]) => [
    ...claims.map(
      (claim) => [namespace, `pvc-backup-${claim}`, 36 * 3600] as const
    ),
    [namespace, "pvc-backup-verify", 8 * 86_400] as const,
  ]),
] as const;

export const photosBackupSchedules = [
  ["photos", "photos-backup", 36 * 3600],
  ["photos", "photos-restore-drill", 8 * 86_400],
] as const;
