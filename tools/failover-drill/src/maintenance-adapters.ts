import type { Evidence } from "./maintenance-schema.ts";

type Fleet = NonNullable<Evidence["fleet"]>;
type Quorum = NonNullable<Evidence["quorum"]>;
type Storage = NonNullable<Evidence["storage"]>;
type Longhorn = Exclude<Storage["longhorn"], string>;

const utc = (value: string) => {
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : undefined;
};

export const projectFleet = (
  enrolled: readonly Pick<Fleet["hosts"][number], "id" | "role">[],
  observations: readonly {
    readonly id: string;
    readonly observed:
      | (Pick<Fleet["hosts"][number], "reachable"> & {
          readonly observedAt: string;
        })
      | null;
  }[]
): Evidence["fleet"] => {
  const hosts: Fleet["hosts"][number][] = [];
  const times: string[] = [];
  for (const { id, role } of enrolled) {
    const matching = observations.filter((host) => host.id === id);
    const observation = matching.length === 1 ? matching[0]?.observed : null;
    const observedAt = observation && utc(observation.observedAt);
    if (observedAt) {
      times.push(observedAt);
    }
    hosts.push(
      observedAt && observation
        ? { id, observedAt, reachable: observation.reachable, role }
        : { id, reachable: "unknown", role }
    );
  }
  const [observedAt] = times.toSorted();
  if (observedAt !== undefined) {
    return { hosts, observedAt };
  }
};

export const projectQuorum = (
  datastore: Quorum["datastore"],
  evidence: {
    readonly collectedAt: string;
    readonly etcdMembers:
      | "unknown"
      | readonly (Pick<
          Quorum["members"][number],
          "healthy" | "id" | "started"
        > & { readonly learner: boolean })[];
  }
): Evidence["quorum"] => {
  const observedAt = utc(evidence.collectedAt);
  if (!observedAt || evidence.etcdMembers === "unknown") {
    return undefined;
  }
  return {
    datastore,
    members: evidence.etcdMembers.map(({ healthy, id, learner, started }) => ({
      healthy,
      id,
      started,
      voter: !learner,
    })),
    observedAt,
  };
};

export const projectLonghorn = (
  report: Pick<Longhorn, "placeNow" | "rebuildAfterHostLoss"> & {
    readonly volumes: readonly unknown[];
  },
  reviewed: Longhorn["volumes"]
): Storage["longhorn"] =>
  report.volumes.length === reviewed.length
    ? {
        placeNow: report.placeNow,
        rebuildAfterHostLoss: report.rebuildAfterHostLoss,
        volumes: reviewed,
      }
    : "unknown";
