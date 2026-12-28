import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

import { manifests } from "../../../deploy/postgres/manifests.ts";

const [source] = manifests["cluster.yaml"];
const lsnLogBytes = 2n ** 32n;
type RecoveryTarget =
  | { targetTime: string }
  | { targetLSN: string }
  | { backupID: string; targetName: string };

const utcMicros = (value: string): bigint => {
  const groups =
    /^(?<seconds>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(?<fraction>\d{1,6}))?Z$/u.exec(
      value
    )?.groups;
  const seconds = groups?.seconds;
  const millis = Date.parse(`${seconds}Z`);
  if (
    !seconds ||
    seconds.startsWith("0000") ||
    !Number.isFinite(millis) ||
    new Date(millis).toISOString().slice(0, 19) !== seconds
  ) {
    throw new Error(
      "Expected a valid UTC targetTime (YYYY-MM-DDTHH:mm:ss[.ffffff]Z)"
    );
  }
  return (
    BigInt(millis) * 1000n + BigInt((groups?.fraction ?? "").padEnd(6, "0"))
  );
};

const lsn = (value: string): bigint => {
  if (!/^[\dA-F]{1,8}\/[\dA-F]{1,8}$/iu.test(value)) {
    throw new Error("Expected a valid PostgreSQL LSN (HEX/HEX)");
  }
  const [high, low] = value.split("/");
  return BigInt(`0x${high}`) * lsnLogBytes + BigInt(`0x${low}`);
};

export const validateRecoveryTarget = (input: unknown): RecoveryTarget => {
  if (!input || typeof input !== "object") {
    throw new Error(
      "Specify exactly one of targetTime, targetLSN or targetName"
    );
  }
  const keys = Object.keys(input);
  const [key, ...rest] = keys.filter((field) => field !== "backupId");
  if (!key || rest.length !== 0) {
    throw new Error(
      "Specify exactly one of targetTime, targetLSN or targetName"
    );
  }
  if (key !== "targetName" && keys.includes("backupId")) {
    throw new Error("Specify backupId only with targetName");
  }
  const value: unknown = Reflect.get(input, key);
  if (typeof value !== "string") {
    throw new TypeError("The recovery target must be a string");
  }
  switch (key) {
    case "targetTime": {
      const targetTime = value.trim();
      utcMicros(targetTime);
      return { targetTime };
    }
    case "targetLSN": {
      const targetLSN = value.trim().toUpperCase();
      lsn(targetLSN);
      return { targetLSN };
    }
    case "targetName": {
      if (
        !value.trim() ||
        value.includes("\0") ||
        Buffer.byteLength(value) > 63
      ) {
        throw new Error(
          "Expected a nonempty PostgreSQL restore point name of at most 63 bytes"
        );
      }
      const backupID: unknown = Object.hasOwn(input, "backupId")
        ? Reflect.get(input, "backupId")
        : null;
      if (typeof backupID !== "string" || !backupID.trim()) {
        throw new Error("Named restore points require the Barman backupId");
      }
      return { backupID: backupID.trim(), targetName: value };
    }
    default: {
      throw new Error(
        "Specify exactly one of targetTime, targetLSN or targetName"
      );
    }
  }
};

export const buildRecoveryCluster = (name: string, input: unknown) => {
  if (
    name === source.metadata.name ||
    !/^[a-z](?:[a-z\d-]{0,48}[a-z\d])?$/u.test(name)
  ) {
    throw new Error(
      "Use a new CNPG Cluster name (a DNS label of at most 50 characters)"
    );
  }
  const {
    affinity,
    enableSuperuserAccess,
    imageCatalogRef,
    instances,
    managed,
    plugins: [archive],
    postgresql,
    priorityClassName,
    resources,
    storage,
  } = source.spec;
  return {
    apiVersion: source.apiVersion,
    kind: source.kind,
    metadata: { name, namespace: source.metadata.namespace },
    spec: {
      affinity,
      bootstrap: {
        recovery: {
          recoveryTarget: validateRecoveryTarget(input),
          source: source.metadata.name,
        },
      },
      enableSuperuserAccess,
      externalClusters: [
        {
          name: source.metadata.name,
          plugin: {
            name: archive.name,
            parameters: {
              ...archive.parameters,
              serverName: source.metadata.name,
            },
          },
        },
      ],
      imageCatalogRef,
      instances,
      managed,
      postgresql,
      priorityClassName,
      resources,
      storage,
    },
  };
};

interface BaseBackup {
  readonly completedAt: string;
  readonly endLSN: string;
  readonly startLSN: string;
  readonly timeline: number;
}

interface ArchivedWal {
  readonly name: string;
  readonly gzip: Uint8Array;
  // From a trusted copy of the uncompressed segment.
  readonly sha256: string;
}

interface ArchiveDrill {
  readonly backups: readonly BaseBackup[];
  readonly wal: readonly ArchivedWal[];
  readonly segmentBytes: number;
  readonly target: {
    readonly timeline: number;
    readonly lsn: string;
    readonly time: string;
  };
}

const walName = (timeline: number, segment: bigint, segmentsPerLog: bigint) => {
  const hex = (part: bigint) =>
    part.toString(16).toUpperCase().padStart(8, "0");
  return (
    hex(BigInt(timeline)) +
    hex(segment / segmentsPerLog) +
    hex(segment % segmentsPerLog)
  );
};

const verifyWal = (
  name: string,
  object: ArchivedWal | undefined,
  segmentBytes: number
) => {
  if (!object) {
    throw new Error(`Missing WAL segment ${name}`);
  }
  let bytes: Buffer;
  try {
    bytes = gunzipSync(object.gzip, { maxOutputLength: segmentBytes });
  } catch (error) {
    throw new Error(`Unreadable WAL segment ${name}`, { cause: error });
  }
  if (bytes.byteLength !== segmentBytes) {
    throw new Error(`Truncated WAL segment ${name}`);
  }
  if (createHash("sha256").update(bytes).digest("hex") !== object.sha256) {
    throw new Error(`WAL checksum mismatch for ${name}`);
  }
};

export const verifyArchiveContinuity = ({
  backups,
  wal,
  segmentBytes,
  target,
}: ArchiveDrill) => {
  if (
    !Number.isInteger(segmentBytes) ||
    segmentBytes < 2 ** 20 ||
    segmentBytes > 2 ** 30 ||
    !Number.isInteger(Math.log2(segmentBytes))
  ) {
    throw new Error("Invalid PostgreSQL WAL segment size");
  }
  if (
    !Number.isInteger(target.timeline) ||
    target.timeline < 1 ||
    target.timeline > 0xff_ff_ff_ff
  ) {
    throw new Error("Invalid PostgreSQL timeline");
  }

  const targetTime = utcMicros(target.time);
  const targetLSN = lsn(target.lsn);
  let backup: { start: bigint; time: bigint } | undefined;
  for (const item of backups) {
    if (item.timeline !== target.timeline) {
      continue;
    }
    const time = utcMicros(item.completedAt);
    const end = lsn(item.endLSN);
    if (
      time >= targetTime ||
      end > targetLSN ||
      (backup && time <= backup.time)
    ) {
      continue;
    }
    const start = lsn(item.startLSN);
    if (start > end) {
      throw new Error("Base backup starts after it ends");
    }
    backup = { start, time };
  }
  if (!backup) {
    throw new Error(
      "No completed base backup on the target timeline before the target"
    );
  }
  const objects = new Map<string, ArchivedWal>();
  for (const object of wal) {
    if (objects.has(object.name)) {
      throw new Error(`Duplicate WAL segment ${object.name}`);
    }
    objects.set(object.name, object);
  }

  const size = BigInt(segmentBytes);
  for (
    let segment = backup.start / size;
    segment <= targetLSN / size;
    segment += 1n
  ) {
    const name = walName(target.timeline, segment, lsnLogBytes / size);
    verifyWal(name, objects.get(name), segmentBytes);
  }
};

if (import.meta.main) {
  const [name, key, value, backupId, ...rest] = process.argv.slice(2);
  try {
    if (!name || !key || !value || rest.length > 0) {
      throw new Error(
        "Usage: node tools/postgres-ops/src/pitr-drill.ts NAME targetTime|targetLSN VALUE or NAME targetName VALUE BACKUP_ID"
      );
    }
    console.log(
      JSON.stringify(
        buildRecoveryCluster(name, {
          [key]: value,
          ...(backupId !== undefined && { backupId }),
        }),
        null,
        2
      )
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
