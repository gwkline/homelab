import type { EventsWatch } from "@homelab/api/events";
import type { PodSummary } from "@homelab/domain/pod";

export type JobEvent = EventsWatch["events"][number];
export interface ActivityGroup {
  readonly key: string;
  readonly kind: "Job" | "CronJob";
  readonly namespace: string;
  readonly name: string;
  readonly uid: string | null;
  readonly pods: readonly PodSummary[];
  readonly events: readonly JobEvent[];
}

export const activityOf = (
  pods: readonly PodSummary[],
  events: readonly JobEvent[]
): ActivityGroup[] => {
  const groups = new Map<string, ActivityGroup>();
  const put = (key: string, input: Omit<ActivityGroup, "key">) => {
    const old = groups.get(key);
    groups.set(key, {
      events: [...(old?.events ?? []), ...input.events],
      key,
      kind: input.kind,
      name: input.name,
      namespace: input.namespace,
      pods: [...(old?.pods ?? []), ...input.pods],
      uid: input.uid,
    });
  };
  for (const pod of pods) {
    const owner = pod.owners?.find(
      (candidate) => candidate.controller && candidate.kind === "Job"
    );
    if (!owner) {
      continue;
    }
    const key = owner.uid
      ? `Job:${pod.namespace}:${owner.uid}`
      : `Job:${pod.namespace}:${owner.name}:pod:${pod.uid ?? pod.name}`;
    put(key, {
      events: [],
      kind: "Job",
      name: owner.name,
      namespace: pod.namespace,
      pods: [pod],
      uid: owner.uid,
    });
  }
  for (const event of events) {
    const kind = event.involvedKind.toLocaleLowerCase();
    if (
      (kind !== "job" && kind !== "cronjob") ||
      event.involvedNamespace === null
    ) {
      continue;
    }
    const normalizedKind = kind === "job" ? "Job" : "CronJob";
    const key = event.involvedUid
      ? `${normalizedKind}:${event.involvedNamespace}:${event.involvedUid}`
      : `Event:${event.uid}`;
    put(key, {
      events: [event],
      kind: normalizedKind,
      name: event.involvedName,
      namespace: event.involvedNamespace,
      pods: [],
      uid: event.involvedUid,
    });
  }
  return [...groups.values()].toSorted(
    (a, b) =>
      a.namespace.localeCompare(b.namespace) ||
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name) ||
      (a.uid ?? a.key).localeCompare(b.uid ?? b.key)
  );
};

export const matchesActivity = (
  group: ActivityGroup,
  search: string,
  namespace?: string,
  status?: string
) =>
  (namespace === undefined || group.namespace === namespace) &&
  (status === undefined ||
    (status === "pods" && group.pods.length > 0) ||
    (status === "warning" &&
      group.events.some((event) => event.type === "Warning")) ||
    (status === "normal" &&
      group.events.some((event) => event.type === "Normal")) ||
    (status === "events" && group.events.length > 0)) &&
  (search === "" ||
    `${group.namespace} ${group.kind} ${group.name} ${group.uid ?? ""} ${group.pods
      .map((pod) => `${pod.name} ${pod.phase} ${pod.waitingReason ?? ""}`)
      .join(
        " "
      )} ${group.events.map((event) => `${event.reason} ${event.type}`).join(" ")}`
      .toLocaleLowerCase()
      .includes(search));
