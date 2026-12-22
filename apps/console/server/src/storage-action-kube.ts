import { backupStorage, isBackupStorage } from "@homelab/api/action-policy";
import type {
  BackupStatus,
  ConsoleAction,
  PvcLookup,
} from "@homelab/api/actions";
import { parseMemoryQuantity } from "@homelab/domain/quantity";
import { DateTime, Effect, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import {
  actionFailure,
  batch,
  getObject,
  JobTemplate,
  patchObject,
  readObject,
} from "./action-kube-transport.ts";
import type { LiveObject, Transport } from "./action-kube-transport.ts";

type StorageAction = Extract<
  ConsoleAction,
  { _tag: "CleanupPvc" | "ExpandPvc" | "RunRestoreDrill" | "TriggerBackup" }
>;

const templates = {
  CleanupPvc: "pg-backup-cleanup",
  RunRestoreDrill: "pg-restore-drill",
  TriggerBackup: "pg-backup",
} as const;
const prefixes = {
  CleanupPvc: "pg-backup-cleanup-",
  RunRestoreDrill: "pg-restore-drill-",
  TriggerBackup: "pg-backup-now-",
} as const;
const { name, namespace } = backupStorage;
const cronPath = (cron: string) => batch(namespace, `cronjobs/${cron}`);
const jobsPath = batch(namespace, "jobs");
const actionLabel = "homelab.gwkline.io/storage-action";
const pvcPath = `/api/v1/namespaces/${namespace}/persistentvolumeclaims/${name}`;

const JobList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      metadata: Schema.Struct({
        creationTimestamp: Schema.String,
        deletionTimestamp: Schema.optionalKey(Schema.String),
        name: Schema.String,
      }),
      status: Schema.optionalKey(
        Schema.Struct({
          completionTime: Schema.optionalKey(Schema.String),
          conditions: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({
                lastTransitionTime: Schema.String,
                status: Schema.String,
                type: Schema.String,
              })
            )
          ),
        })
      ),
    })
  ),
  metadata: Schema.Struct({ continue: Schema.optionalKey(Schema.String) }),
});
const timestamp = (value: unknown) =>
  typeof value === "string"
    ? Option.getOrNull(Option.map(DateTime.make(value), DateTime.formatIso))
    : null;
const freshnessOf = (now: number, lastSuccess: string | null) => {
  if (lastSuccess === null) {
    return "unknown";
  }
  const then = DateTime.toEpochMillis(DateTime.makeUnsafe(lastSuccess));
  return now - then > 36 * 3_600_000 ? "overdue" : "fresh";
};

const listJobs = Effect.fnUntraced(function* (send: Transport) {
  const jobs: (typeof JobList.Type.items)[number][] = [];
  let cursor = "";
  do {
    const response = yield* HttpClientRequest.get(jobsPath).pipe(
      HttpClientRequest.setUrlParams({
        continue: cursor,
        labelSelector: actionLabel,
        limit: "200",
      }),
      send
    );
    const page = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(JobList)),
      Effect.mapError(() => actionFailure("unavailable"))
    );
    jobs.push(...page.items);
    cursor = page.metadata.continue ?? "";
  } while (cursor);
  return jobs.toSorted((a, b) =>
    b.metadata.creationTimestamp.localeCompare(a.metadata.creationTimestamp)
  );
});

const terminal = (job: (typeof JobList.Type.items)[number]) =>
  job.status?.conditions?.find(
    (c) => c.status === "True" && (c.type === "Complete" || c.type === "Failed")
  );

type Jobs = typeof JobList.Type.items;
const activeJob = (jobs: Jobs, prefix: string) =>
  jobs.find(
    (j) =>
      j.metadata.name.startsWith(prefix) &&
      !j.metadata.deletionTimestamp &&
      !terminal(j)
  )?.metadata.name ?? null;

const runningBackup = (cron: LiveObject, jobs: Jobs) => {
  const scheduled = Array.isArray(cron.status?.active)
    ? cron.status.active.find(
        (job): job is { name: string } => typeof job?.name === "string"
      )
    : undefined;
  return scheduled?.name ?? activeJob(jobs, prefixes.TriggerBackup);
};

export const getBackupStatus = Effect.fnUntraced(function* (
  send: Transport,
  now: number
) {
  const cron = yield* getObject(send, cronPath(name));
  const schedule = cron.spec?.schedule;
  if (typeof schedule !== "string") {
    return yield* actionFailure("unavailable");
  }
  const jobs = yield* listJobs(send);
  const manualTimes = jobs
    .filter((job) => job.metadata.name.startsWith(prefixes.TriggerBackup))
    .map((job) => timestamp(job.status?.completionTime));
  const lastSuccess =
    [timestamp(cron.status?.lastSuccessfulTime), ...manualTimes]
      .filter((at) => at !== null)
      .toSorted()
      .at(-1) ?? null;
  const drills = jobs.flatMap((job) => {
    if (!job.metadata.name.startsWith(prefixes.RunRestoreDrill)) {
      return [];
    }
    const condition = terminal(job);
    const at = timestamp(condition?.lastTransitionTime);
    return condition && at
      ? [
          {
            at,
            name: job.metadata.name,
            outcome: condition.type === "Complete" ? "succeeded" : "failed",
          } as const,
        ]
      : [];
  });
  return {
    activeBackup: runningBackup(cron, jobs),
    activeCleanup: activeJob(jobs, prefixes.CleanupPvc),
    activeDrill: activeJob(jobs, prefixes.RunRestoreDrill),
    freshness: freshnessOf(now, lastSuccess),
    lastDrill: drills.toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null,
    lastSuccess,
    schedule,
    target: { ...backupStorage, uid: cron.metadata.uid },
  } satisfies BackupStatus;
});

const PvcSpec = Schema.Struct({
  resources: Schema.Struct({
    requests: Schema.Struct({ storage: Schema.String }),
  }),
  storageClassName: Schema.optionalKey(Schema.String),
  volumeMode: Schema.optionalKey(Schema.String),
});

const pvcOptions = Effect.fnUntraced(function* (
  send: Transport,
  pvc: LiveObject
) {
  const spec = yield* Schema.decodeUnknownEffect(PvcSpec)(pvc.spec).pipe(
    Effect.mapError(() => actionFailure("unavailable"))
  );
  const requestedStorage = spec.resources.requests.storage;
  const requestedBytes = parseMemoryQuantity(requestedStorage);
  if (!(requestedBytes > 0 && Number.isFinite(requestedBytes))) {
    return yield* actionFailure("unavailable");
  }
  const bound = pvc.status?.phase === "Bound";
  const storageClass =
    bound && spec.storageClassName
      ? yield* HttpClientRequest.get(
          `/apis/storage.k8s.io/v1/storageclasses/${encodeURIComponent(spec.storageClassName)}`
        ).pipe(
          send,
          Effect.flatMap((response) => response.json),
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.Struct({
                allowVolumeExpansion: Schema.optionalKey(Schema.Boolean),
              })
            )
          ),
          Effect.option
        )
      : undefined;
  return {
    canCleanup: bound && (spec.volumeMode ?? "Filesystem") === "Filesystem",
    canExpand:
      storageClass?._tag === "Some" &&
      storageClass.value.allowVolumeExpansion === true,
    requestedBytes,
    requestedStorage,
    target: { ...backupStorage, uid: pvc.metadata.uid },
  };
});

export const getPvcStatus = Effect.fnUntraced(function* (
  send: Transport,
  target: PvcLookup
) {
  if (!isBackupStorage(target)) {
    return null;
  }
  return yield* pvcOptions(send, yield* getObject(send, pvcPath));
});

export const mutateStorage = Effect.fnUntraced(function* (
  send: Transport,
  action: StorageAction,
  id: string
) {
  if (!isBackupStorage(action.target)) {
    return yield* actionFailure("not-eligible");
  }
  const pvcAction = action._tag === "ExpandPvc" || action._tag === "CleanupPvc";
  const pvc = pvcAction
    ? yield* readObject(send, pvcPath, action.target)
    : null;
  const options = pvc ? yield* pvcOptions(send, pvc) : null;
  if (action._tag === "ExpandPvc") {
    if (
      !pvc ||
      !options?.canExpand ||
      action.storageGi * 1_073_741_824 <= options.requestedBytes
    ) {
      return yield* actionFailure("not-eligible");
    }
    return yield* patchObject(send, pvcPath, pvc, {
      resources: { requests: { storage: `${action.storageGi}Gi` } },
    });
  }
  if (action._tag === "CleanupPvc" && !options?.canCleanup) {
    return yield* actionFailure("not-eligible");
  }
  const cron = yield* pvcAction
    ? getObject(send, cronPath(name))
    : readObject(send, cronPath(name), action.target);
  const jobs = yield* listJobs(send);
  if (
    runningBackup(cron, jobs) ||
    activeJob(jobs, prefixes.CleanupPvc) ||
    activeJob(jobs, prefixes.RunRestoreDrill)
  ) {
    return yield* actionFailure("not-eligible");
  }
  const templateSource =
    action._tag === "TriggerBackup"
      ? cron
      : yield* getObject(send, cronPath(templates[action._tag]));
  const template = yield* Schema.decodeUnknownEffect(JobTemplate)(
    templateSource.spec?.jobTemplate
  ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  yield* HttpClientRequest.post(jobsPath).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {
        ...template.metadata,
        labels: {
          ...template.metadata?.labels,
          [actionLabel]: templates[action._tag],
        },
        name: `${prefixes[action._tag]}${id}`,
        namespace,
      },
      spec: template.spec,
    }),
    send
  );
});
