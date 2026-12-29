import { stringify } from "yaml";

export const backupSpec = (seconds: number, script?: string) => ({
  activeDeadlineSeconds: seconds,
  template: {
    spec: {
      containers: [
        { args: script === undefined ? [] : [script], name: "restic" },
      ],
    },
  },
});

export const backupScript = `set -eu
restic backup /fixture-library --limit-upload 4000
`;

export const schedule = (
  name: string,
  seconds: number,
  lastSuccessfulTime?: string,
  active: readonly { readonly name: string; readonly uid?: string }[] = [],
  suspend = false
) => ({
  kind: "CronJob",
  metadata: { name, namespace: "backup", uid: `fixture-uid-${name}` },
  spec: {
    jobTemplate: {
      spec: backupSpec(
        seconds,
        name === "nas-backup" ? backupScript : undefined
      ),
    },
    startingDeadlineSeconds: 21_600,
    suspend,
  },
  status: { active, lastSuccessfulTime },
});

export const healthyNasSchedules = (lastSuccess: string) => [
  schedule("nas-backup", 86_400, lastSuccess),
  schedule("nas-backup-verify", 21_600, lastSuccess),
  schedule("nas-restore-drill", 3600, lastSuccess),
];

export const renderedNasSchedules = [
  ...healthyNasSchedules("").map(({ kind, metadata, spec }) => ({
    kind,
    metadata: { name: metadata.name, namespace: metadata.namespace },
    spec: { jobTemplate: spec.jobTemplate, startingDeadlineSeconds: 21_600 },
  })),
  ...Array.from({ length: 18 }, (_, index) =>
    schedule(`pvc-backup-${index}`, 3600)
  ),
  {
    ...schedule("nas-backup", 60),
    metadata: { name: "nas-backup", namespace: "other" },
  },
]
  .map((doc) => stringify(doc))
  .join("---\n");
