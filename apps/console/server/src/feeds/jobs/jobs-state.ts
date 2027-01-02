import { JobsWatch } from "@homelab/api/jobs";
import type {
  CronJobInventory as CronJobRow,
  JobInventory as JobRow,
  JobsWatch as JobsWatchType,
} from "@homelab/api/jobs";
import type { CronJob } from "@homelab/domain/cronjob";
import type { Job } from "@homelab/domain/job";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { isPermanent, statusAfter } from "@homelab/k8s/errors";
import { cronJobSpec } from "@homelab/k8s/kinds/cronjob";
import { jobSpec } from "@homelab/k8s/kinds/job";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { KindSpec } from "@homelab/k8s/registry";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  Stream,
  SynchronizedRef,
} from "effect";

type Status = JobsWatchType["jobStatus"];
interface State {
  jobs: ReadonlyMap<string, Job>;
  cronJobs: ReadonlyMap<string, CronJob>;
  jobStatus: Status;
  cronJobStatus: Status;
  lastUpdatedAt: string | null;
}
const key = (row: { namespace: string; name: string }) =>
  `${row.namespace}/${row.name}`;
const initial: State = {
  cronJobStatus: "reconnecting",
  cronJobs: new Map(),
  jobStatus: "reconnecting",
  jobs: new Map(),
  lastUpdatedAt: null,
};
const fold = <A>(
  map: ReadonlyMap<string, A>,
  event: ResourceEvent<A>,
  identity: (value: A) => { namespace: string; name: string; uid?: string }
) => {
  if (event.type === "SYNC") {
    return new Map(event.values.slice(-2000).map((v) => [key(identity(v)), v]));
  }
  const next = new Map(map);
  const item = identity(event.value);
  const id = key(item);
  if (event.type === "DELETED") {
    const old = map.get(id);
    const oldUid = old === undefined ? undefined : identity(old).uid;
    if (oldUid && item.uid && oldUid !== item.uid) {
      return map;
    }
    next.delete(id);
  } else {
    next.set(id, event.value);
  }
  while (next.size > 2000) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    next.delete(oldest);
  }
  return next;
};
export const jobInventoryOf = (j: Job): JobRow => ({
  ...(j.active === undefined ? {} : { active: j.active }),
  completionTime: j.completionTime,
  conditions: j.conditions.map((c) => ({
    lastTransitionTime: c.lastTransitionTime,
    reason: c.reason,
    status: c.status,
    type: c.type,
  })),
  created: j.created,
  ...(j.failed === undefined ? {} : { failed: j.failed }),
  name: j.name,
  namespace: j.namespace,
  ownerKind: j.ownerKind ?? null,
  ownerName: j.owner,
  ownerUid: j.ownerUid ?? null,
  startTime: j.startTime,
  ...(j.succeeded === undefined ? {} : { succeeded: j.succeeded }),
  suspend: j.suspend,
  uid: j.uid ?? null,
});
export const cronJobInventoryOf = (c: CronJob): CronJobRow => ({
  activeJobs: (c.status?.active ?? []).flatMap((j) =>
    j.name ? [{ name: j.name, uid: j.uid ?? null }] : []
  ),
  concurrencyPolicy: c.spec.concurrencyPolicy ?? "Allow",
  created: c.metadata.creationTimestamp,
  lastScheduleTime: c.status?.lastScheduleTime ?? null,
  lastSuccessfulTime: c.status?.lastSuccessfulTime ?? null,
  manualRunAllowed: c.manualRunAllowed ?? false,
  name: c.metadata.name,
  namespace: c.metadata.namespace,
  schedule: c.spec.schedule,
  suspend: c.spec.suspend ?? false,
  uid: c.metadata.uid ?? null,
});
const statusOf = (s: State): Status => {
  if (
    s.jobStatus === "permission-denied" ||
    s.cronJobStatus === "permission-denied"
  ) {
    return "permission-denied";
  }
  if (s.jobStatus === "reconnecting" || s.cronJobStatus === "reconnecting") {
    return "reconnecting";
  }
  if (s.jobStatus === "unconfirmed" || s.cronJobStatus === "unconfirmed") {
    return "unconfirmed";
  }
  return "live";
};
export class JobsState extends Context.Service<
  JobsState,
  { readonly changes: Stream.Stream<JobsWatchType> }
>()("homelab/JobsState") {
  static readonly layer = Layer.effect(
    JobsState,
    Effect.gen(function* () {
      const k8s = yield* Kubernetes;
      const ref = yield* SynchronizedRef.make(initial);
      const bus = yield* PubSub.sliding<JobsWatchType>({
        capacity: 1,
        replay: 1,
      });
      const snapshot = (s: State) =>
        JobsWatch.make({
          cronJobStatus: s.cronJobStatus,
          cronJobs: [...s.cronJobs.values()].map(cronJobInventoryOf),
          jobStatus: s.jobStatus,
          jobs: [...s.jobs.values()].map(jobInventoryOf),
          lastUpdatedAt: s.lastUpdatedAt,
          status: statusOf(s),
        });
      yield* PubSub.publish(bus, snapshot(initial));
      const publish = (update: (s: State) => State) =>
        SynchronizedRef.updateEffect(ref, (old) =>
          Effect.gen(function* () {
            const state = update(old);
            yield* PubSub.publish(bus, snapshot(state));
            return state;
          })
        );
      const run = <A>(
        spec: KindSpec<A>,
        status: (s: State, value: Status) => State,
        statusIn: (s: State) => Status,
        select: (s: State) => ReadonlyMap<string, A>,
        set: (s: State, value: ReadonlyMap<string, A>) => State,
        identity: (value: A) => {
          namespace: string;
          name: string;
          uid?: string;
        }
      ) =>
        k8s
          .watchKind(spec, {
            onStatus: (s) =>
              s._tag === "live"
                ? Effect.void
                : publish((old) =>
                    status(
                      old,
                      s._tag === "permanent"
                        ? "permission-denied"
                        : "reconnecting"
                    )
                  ),
          })
          .pipe(
            Stream.runForEach((event) =>
              SynchronizedRef.updateEffect(ref, (old) =>
                Effect.gen(function* () {
                  const now = DateTime.formatIso(yield* DateTime.now);
                  const next = set(old, fold(select(old), event, identity));
                  const live = status(next, statusAfter(event, statusIn(old)));
                  const state = { ...live, lastUpdatedAt: now };
                  yield* PubSub.publish(bus, snapshot(state));
                  return state;
                })
              )
            ),
            Effect.catchTag("KubernetesError", (error) =>
              publish((old) =>
                status(
                  old,
                  isPermanent(error) ? "permission-denied" : "reconnecting"
                )
              )
            ),
            Effect.forkScoped
          );
      yield* run(
        jobSpec,
        (s, jobStatus) => ({ ...s, jobStatus }),
        (s) => s.jobStatus,
        (s) => s.jobs,
        (s, jobs) => ({ ...s, jobs }),
        (v) => {
          const j = v;
          return {
            name: j.name,
            namespace: j.namespace,
            ...(j.uid === undefined ? {} : { uid: j.uid }),
          };
        }
      );
      yield* run(
        cronJobSpec,
        (s, cronJobStatus) => ({ ...s, cronJobStatus }),
        (s) => s.cronJobStatus,
        (s) => s.cronJobs,
        (s, cronJobs) => ({ ...s, cronJobs }),
        (v) => {
          const c = v;
          return {
            name: c.metadata.name,
            namespace: c.metadata.namespace,
            ...(c.metadata.uid === undefined ? {} : { uid: c.metadata.uid }),
          };
        }
      );
      return JobsState.of({ changes: Stream.fromPubSub(bus) });
    })
  );
}
