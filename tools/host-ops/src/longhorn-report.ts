// Read-only Longhorn eligibility: evaluates a supplied snapshot and never talks
// to a cluster or a host. Every unknown blocks rather than assumes.
import { Schema } from "effect";

const MAX_AGE_MS = 15 * 60 * 1000;
const RESTORE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// values.yaml storageMinimalAvailablePercentage, and the 30% an OS disk keeps.
const MIN_RESERVE = 0.15;
const ROOT_RESERVE = 0.3;

const Bytes = Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));
const Text = Schema.NullOr(Schema.String);

const Disk = Schema.Struct({
  approved: Schema.optionalKey(Schema.Boolean),
  capacityBytes: Bytes,
  filesystem: Text,
  measuredAt: Text,
  name: Schema.String,
  /** Longhorn bytes already scheduled for volumes this snapshot omits. */
  otherCommittedBytes: Bytes,
  reservedBytes: Bytes,
  role: Schema.Literals([
    "dedicated",
    "root",
    "boot",
    "other",
    "work",
    "nas",
    "unknown",
  ]),
  usedBytes: Bytes,
});

const Host = Schema.Struct({
  approved: Schema.optionalKey(Schema.Boolean),
  disks: Schema.Array(Disk),
  name: Schema.String,
  online: Schema.Boolean,
  physicalHost: Text,
});

const Replica = Schema.Struct({
  filesystem: Schema.String,
  healthy: Schema.Boolean,
  host: Schema.String,
  stale: Schema.Boolean,
  usedBytes: Bytes,
});

const Gate = Schema.Struct({
  fencing: Schema.NullOr(
    Schema.Struct({
      method: Schema.String,
      verifiedAt: Schema.String,
    })
  ),
  offNodeBackup: Schema.Boolean,
  operatorApproved: Schema.Boolean,
  restoreVerifiedAt: Text,
  singleWriter: Schema.Boolean,
});

const Volume = Schema.Struct({
  expansionBytes: Bytes,
  gate: Schema.optionalKey(Gate),
  name: Schema.String,
  namespace: Schema.String,
  replicas: Schema.Array(Replica),
  sizeBytes: Bytes,
  snapshotBytes: Bytes,
  workload: Schema.Literals([
    "application",
    "work",
    "photos",
    "database-replication",
  ]),
});

export const Snapshot = Schema.Struct({
  hosts: Schema.Array(Host),
  now: Schema.String,
  volumes: Schema.Array(Volume),
});
export type Snapshot = typeof Snapshot.Type;

export const decodeSnapshot = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Snapshot),
  { onExcessProperty: "error" }
);

type Volume = (typeof Snapshot.Type)["volumes"][number];
type Replica = Volume["replicas"][number];

export type Verdict = "yes" | "no" | "blocked";

export interface Destination {
  readonly host: string;
  readonly physicalHost: string;
  readonly filesystem: string;
}

interface Filesystem extends Destination {
  readonly freeBytes: number;
}

export interface VolumeReport {
  readonly name: string;
  readonly current: readonly string[];
  readonly intended: readonly string[];
  readonly flags: readonly string[];
  /** Why cutover and forced detach are refused; empty when evidence is complete. */
  readonly gate: readonly string[];
}

export interface Report {
  readonly placeNow: Verdict;
  readonly rebuildAfterHostLoss: Verdict;
  readonly blockers: readonly string[];
  readonly excluded: readonly string[];
  readonly refused: readonly string[];
  readonly volumes: readonly VolumeReport[];
}

const fresh = (at: string | null, now: number, maxAge: number): boolean => {
  if (at === null) {
    return false;
  }
  const age = now - Date.parse(at);
  return age >= 0 && age <= maxAge;
};

const refusal = (volume: Volume): string | null => {
  if (volume.workload === "work" || volume.namespace.startsWith("work")) {
    return "Work data stays local";
  }
  if (volume.workload === "photos" || volume.namespace === "photos") {
    return "Photos data stays local";
  }
  if (
    volume.workload === "database-replication" ||
    volume.namespace === "database"
  ) {
    return "database HA is the database's replication, not Longhorn's";
  }
  return null;
};

const perReplica = (volume: Volume): number | null => {
  const { expansionBytes, sizeBytes, snapshotBytes } = volume;
  return sizeBytes === null || snapshotBytes === null || expansionBytes === null
    ? null
    : sizeBytes + snapshotBytes + expansionBytes;
};

const worst = (
  values: readonly (number | null)[],
  pick: (...numbers: number[]) => number
): number | null =>
  values.includes(null) ? null : pick(...(values as number[]));

/** Free bytes of one filesystem, or why they are unknown. */
const measure = (
  disks: readonly (typeof Disk.Type)[],
  now: number
): number | string => {
  if (disks.some((d) => d.role === "unknown")) {
    return "unknown device";
  }
  const capacity = worst(
    disks.map((d) => d.capacityBytes),
    Math.min
  );
  const used = worst(
    disks.map((d) => d.usedBytes),
    Math.max
  );
  const reserved = worst(
    disks.map((d) => d.reservedBytes),
    Math.max
  );
  const other = worst(
    disks.map((d) => d.otherCommittedBytes),
    Math.max
  );
  if (
    capacity === null ||
    used === null ||
    reserved === null ||
    other === null ||
    disks.some((d) => !fresh(d.measuredAt, now, MAX_AGE_MS))
  ) {
    return "missing or stale measurements";
  }
  const floor = disks.some((d) => d.role === "root" || d.role === "boot")
    ? ROOT_RESERVE
    : MIN_RESERVE;
  return (
    capacity - used - Math.max(reserved, Math.ceil(capacity * floor)) - other
  );
};

// One budget per physical host + underlying filesystem, however many disks or
// mount paths report it.
const budget = (snapshot: Snapshot, now: number) => {
  const blockers: string[] = [];
  const excluded: string[] = [];
  const groups = new Map<
    string,
    { host: Snapshot["hosts"][number]; disk: typeof Disk.Type }[]
  >();
  for (const host of snapshot.hosts) {
    for (const disk of host.disks) {
      const key = JSON.stringify([
        host.physicalHost ?? host.name,
        disk.filesystem ?? `unknown:${disk.name}`,
      ]);
      groups.set(key, [...(groups.get(key) ?? []), { disk, host }]);
    }
  }
  const filesystems: Filesystem[] = [];
  for (const entries of groups.values()) {
    const approved = entries.find(
      ({ disk, host }) => host.approved === true && disk.approved === true
    );
    const [first] = entries;
    if (!first) {
      continue;
    }
    const { disk, host } = approved ?? first;
    const label = `${host.name}/${disk.name}`;
    const forbidden = entries.find(
      (entry) => entry.disk.role === "work" || entry.disk.role === "nas"
    );
    if (forbidden) {
      excluded.push(
        `${label}: ${forbidden.disk.role} storage is never eligible`
      );
      continue;
    }
    if (!approved) {
      excluded.push(`${label}: not operator-approved`);
      continue;
    }
    if (!host.online) {
      excluded.push(`${label}: host offline`);
      continue;
    }
    const measured = measure(
      entries.map((entry) => entry.disk),
      now
    );
    if (host.physicalHost === null || disk.filesystem === null) {
      blockers.push(`${label}: unknown physical host or filesystem`);
    } else if (typeof measured === "string") {
      blockers.push(`${label}: ${measured}`);
    } else {
      filesystems.push({
        filesystem: disk.filesystem,
        freeBytes: measured,
        host: host.name,
        physicalHost: host.physicalHost,
      });
    }
  }
  return { blockers, excluded, filesystems };
};

interface Want {
  readonly name: string;
  readonly bytes: number;
  readonly copies: readonly Destination[];
}

// Greedy, largest volume first onto the emptiest host. It can miss a packing
// that exists, which errs toward "no".
const place = (
  wants: readonly Want[],
  filesystems: readonly Filesystem[],
  free: ReadonlyMap<Destination, number>
) => {
  const remaining = new Map(free);
  const chosen = new Map<string, Destination[]>();
  let complete = [...remaining.values()].every((bytes) => bytes >= 0);
  for (const want of [...wants].toSorted((a, b) => b.bytes - a.bytes)) {
    const copies = [...want.copies];
    while (copies.length < 2) {
      const [target] = filesystems
        .filter(
          (fs) =>
            (remaining.get(fs) ?? -1) >= want.bytes &&
            copies.every((copy) => copy.physicalHost !== fs.physicalHost)
        )
        .toSorted((a, b) => (remaining.get(b) ?? 0) - (remaining.get(a) ?? 0));
      if (!target) {
        complete = false;
        break;
      }
      remaining.set(target, (remaining.get(target) ?? 0) - want.bytes);
      copies.push(target);
    }
    chosen.set(want.name, copies);
  }
  return { chosen, complete, remaining };
};

const gateReasons = (volume: Volume, now: number): string[] => {
  const refused = refusal(volume);
  if (refused !== null) {
    return [refused];
  }
  const { gate } = volume;
  if (!gate) {
    return ["no safety evidence supplied"];
  }
  const reasons: string[] = [];
  if (!gate.offNodeBackup) {
    reasons.push("no off-node backup");
  }
  if (!fresh(gate.restoreVerifiedAt, now, RESTORE_MAX_AGE_MS)) {
    reasons.push("restore not verified in the last 30 days");
  }
  if (!gate.singleWriter) {
    reasons.push("single writer not established");
  }
  if (!gate.fencing) {
    reasons.push("old writer not fenced");
  } else if (gate.fencing.method !== "powered-off") {
    // An isolated node can keep writing to its own replica.
    reasons.push(`unsafe fencing method: ${gate.fencing.method}`);
  } else if (!fresh(gate.fencing.verifiedAt, now, MAX_AGE_MS)) {
    reasons.push("stale fencing evidence");
  }
  if (!gate.operatorApproved) {
    reasons.push("operator has not approved");
  }
  return reasons;
};

const name = (destination: Pick<Destination, "host" | "filesystem">): string =>
  `${destination.host}:${destination.filesystem}`;

/** Where a volume's replicas are now, and what they may still consume. */
const inspect = (
  volume: Volume,
  bytes: number | null,
  snapshot: Snapshot,
  filesystems: readonly Filesystem[]
) => {
  const blockers: string[] = [];
  const copies: Filesystem[] = [];
  const flags: string[] = [];
  const growth: [Filesystem, number][] = [];
  const physical: string[] = [];
  for (const replica of volume.replicas) {
    const host = snapshot.hosts.find((h) => h.name === replica.host);
    const machine = host?.physicalHost ?? replica.host;
    if (physical.includes(machine)) {
      flags.push("colocated");
    }
    physical.push(machine);
    if (replica.stale) {
      flags.push("stale");
    }
    const fs = filesystems.find(
      (candidate) =>
        candidate.physicalHost === machine &&
        candidate.filesystem === replica.filesystem
    );
    if (!(fs && host?.online)) {
      flags.push(host?.online ? "on-ineligible-disk" : "on-offline-host");
      continue;
    }
    // Thin replicas may still grow to their full budget.
    if (replica.usedBytes === null) {
      blockers.push(
        `${volume.namespace}/${volume.name}: unknown replica usage on ${name(replica)}`
      );
    } else if (bytes !== null) {
      growth.push([fs, Math.max(0, bytes - replica.usedBytes)]);
    }
    if (
      replica.healthy &&
      !replica.stale &&
      copies.every((copy) => copy.physicalHost !== machine)
    ) {
      copies.push(fs);
    }
  }
  if (copies.length < 2) {
    flags.push("degraded");
  }
  return {
    blockers,
    copies,
    flags: [...new Set(flags)],
    growth,
    // A healthy copy on an unapproved disk is still a source to copy from.
    readable: volume.replicas.some(
      (replica) =>
        replica.healthy &&
        !replica.stale &&
        snapshot.hosts.some((h) => h.name === replica.host && h.online)
    ),
  };
};

/** Whether every host's copies can be rebuilt on the others after it is lost. */
const survivesAnyLoss = (
  wants: readonly Want[],
  filesystems: readonly Filesystem[],
  placed: ReturnType<typeof place>
): boolean =>
  [...new Set(filesystems.map((fs) => fs.physicalHost))].every((lost) => {
    const survivors = filesystems.filter((fs) => fs.physicalHost !== lost);
    return place(
      wants.map((want) => ({
        ...want,
        copies: (placed.chosen.get(want.name) ?? []).filter(
          (copy) => copy.physicalHost !== lost
        ),
      })),
      survivors,
      new Map(survivors.map((fs) => [fs, placed.remaining.get(fs) ?? 0]))
    ).complete;
  });

const volumeReport = (
  volume: Volume,
  now: number,
  flags: ReadonlyMap<string, readonly string[]>,
  chosen: ReadonlyMap<string, readonly Destination[]>
): VolumeReport => {
  const id = `${volume.namespace}/${volume.name}`;
  return {
    current: volume.replicas.map(name),
    flags: flags.get(id) ?? [],
    gate: gateReasons(volume, now),
    intended: (chosen.get(id) ?? []).map(name),
    name: id,
  };
};

export const evaluate = (snapshot: Snapshot): Report => {
  const now = Date.parse(snapshot.now);
  const { blockers, excluded, filesystems } = budget(snapshot, now);
  const free = new Map<Destination, number>(
    filesystems.map((fs) => [fs, fs.freeBytes])
  );
  const refused: string[] = [];
  const wants: Want[] = [];
  const flags = new Map<string, string[]>();
  let impossible = false;

  for (const volume of snapshot.volumes) {
    const id = `${volume.namespace}/${volume.name}`;
    const bytes = perReplica(volume);
    if (bytes === null) {
      blockers.push(`${id}: unknown size, snapshot or expansion budget`);
    }
    const state = inspect(volume, bytes, snapshot, filesystems);
    for (const [fs, growth] of state.growth) {
      free.set(fs, (free.get(fs) ?? 0) - growth);
    }
    blockers.push(...state.blockers);
    flags.set(id, state.flags);
    const why = refusal(volume);
    if (why !== null) {
      refused.push(`${id}: ${why}`);
    } else if (volume.replicas.length > 0 && !state.readable) {
      impossible = true;
      state.flags.push("no-healthy-source");
    } else if (bytes !== null) {
      wants.push({ bytes, copies: state.copies, name: id });
    }
  }

  const placed = place(wants, filesystems, free);
  const assessable = snapshot.volumes.some((v) => refusal(v) === null);
  if (!assessable) {
    blockers.push("no eligible volumes to assess");
  }
  const verdict = (ok: boolean): Verdict => {
    if (blockers.length > 0) {
      return "blocked";
    }
    return ok ? "yes" : "no";
  };
  const placeable = !impossible && placed.complete;
  return {
    blockers,
    excluded,
    placeNow: verdict(placeable),
    rebuildAfterHostLoss: verdict(
      placeable && survivesAnyLoss(wants, filesystems, placed)
    ),
    refused,
    volumes: snapshot.volumes.map((volume) =>
      volumeReport(volume, now, flags, placed.chosen)
    ),
  };
};

const list = (items: readonly string[], empty = "none"): string =>
  items.length > 0 ? items.join(", ") : empty;

export const formatReport = (report: Report): string[] => [
  `two distinct copies now: ${report.placeNow}`,
  `rebuild after losing one host: ${report.rebuildAfterHostLoss}`,
  ...report.blockers.map((line) => `blocked: ${line}`),
  ...report.excluded.map((line) => `excluded: ${line}`),
  ...report.refused.map((line) => `refused: ${line}`),
  ...report.volumes.flatMap((volume) => [
    `volume ${volume.name}`,
    `  current: ${list(volume.current)}`,
    `  intended: ${list(volume.intended)}`,
    `  state: ${list(volume.flags, "ok")}`,
    `  cutover / forced detach: ${
      volume.gate.length > 0
        ? `refused (${volume.gate.join("; ")})`
        : "evidence complete"
    }`,
  ]),
];
