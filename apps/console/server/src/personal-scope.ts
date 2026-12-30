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

// Set on the Console server: its evidence ConfigMaps can still hold a payload
// collected from the whole cluster. An unreadable value keeps the restriction.
export const personalEvidenceOnly = Config.Boolean(
  "CONSOLE_PERSONAL_EVIDENCE_ONLY"
).pipe(
  Config.withDefault(false),
  Effect.orElseSucceed(() => true)
);
