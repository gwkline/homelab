import { Config, Effect } from "effect";

// The reviewed allowlist for the personal publishers. It is the only source of
// both the request paths and the RBAC names, so nothing is listed and filtered.
export const personalBackups = [
  {
    backup: { hours: 24, name: "executor-backup" },
    id: "executor",
    namespace: "agents",
    optional: false,
    restore: null,
    verify: null,
  },
  {
    backup: { hours: 24, name: "pg-backup" },
    id: "postgres",
    namespace: "database",
    optional: false,
    restore: { hours: 24, name: "pg-restore-drill" },
    verify: null,
  },
  {
    backup: { hours: 168, name: "nas-backup" },
    id: "nas",
    namespace: "backup",
    optional: true,
    restore: { hours: 168, name: "nas-restore-drill" },
    verify: { hours: 744, name: "nas-backup-verify" },
  },
] as const;

export const personalWorkloads = [
  { name: "console", namespace: "agents", resource: "deployments" },
  { name: "executor", namespace: "agents", resource: "statefulsets" },
  { name: "hermes", namespace: "agents", resource: "statefulsets" },
  { name: "t3code", namespace: "agents", resource: "statefulsets" },
] as const;

// How long a personal Fleet snapshot stays current.
export const personalMaxAgeSeconds = 900;

export const personalNotes = {
  noDrill: "No automated restore drill.",
  outsideScope: "Not collected: outside the personal scope.",
  unconfirmed: "The latest scheduled run has no recorded success.",
  unverified: "Repository verification is not confirmed.",
} as const;

// Evidence ConfigMaps can still hold a payload collected from the whole cluster,
// so only the exact string "false" reads one.
export const personalEvidenceOnly = Config.String(
  "CONSOLE_PERSONAL_EVIDENCE_ONLY"
).pipe(
  Config.map((value) => value !== "false"),
  Config.withDefault(true),
  Effect.orElseSucceed(() => true)
);
