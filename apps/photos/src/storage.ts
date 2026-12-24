import { stat } from "node:fs/promises";
import nodePath from "node:path";

import {
  Console,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export const DiskProbeError = Data.TaggedError("DiskProbeError")<
  Record<never, never>
>;
type DiskProbeFailure = InstanceType<typeof DiskProbeError>;

interface Space {
  readonly blocks: bigint;
  readonly available: bigint;
  readonly blockSize: bigint;
}

interface Mount {
  readonly uuid: string | null;
  readonly readOnly: boolean;
}

type MountKind = "dedicated" | "invalid_mount" | "missing_or_root";

export class HostDisk extends Context.Service<
  HostDisk,
  {
    readonly mountKind: (
      path: string
    ) => Effect.Effect<MountKind, DiskProbeFailure>;
    readonly mountInfo: (
      path: string
    ) => Effect.Effect<Mount, DiskProbeFailure>;
    readonly space: (path: string) => Effect.Effect<Space, DiskProbeFailure>;
  }
>()("homelab/photos/HostDisk") {}

const statIdentity = (path: string) =>
  Effect.tryPromise({
    catch: () => new DiskProbeError(),
    try: () => stat(path, { bigint: true }),
  });

const dedicatedMount = Effect.fnUntraced(
  function* probeMountKind(fs: FileSystem.FileSystem, path: string) {
    if (!nodePath.isAbsolute(path)) {
      return "invalid_mount" as const;
    }
    const real = yield* fs.realPath(path);
    if (real !== path) {
      return "invalid_mount" as const;
    }
    const target = yield* statIdentity(real);
    if (!target.isDirectory()) {
      return "invalid_mount" as const;
    }
    const root = yield* statIdentity("/");
    if (target.dev === root.dev) {
      return "missing_or_root" as const;
    }
    const parent = yield* statIdentity(nodePath.dirname(real));
    return target.dev === parent.dev && target.ino !== parent.ino
      ? ("missing_or_root" as const)
      : ("dedicated" as const);
  },
  Effect.mapError(() => new DiskProbeError())
);

const commandOutput = Effect.fnUntraced(
  function* readCommand(
    spawner: ChildProcessSpawner["Service"],
    program: string,
    args: readonly string[]
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make(program, args, { stderr: "ignore" })
    );
    const output = yield* Stream.mkString(Stream.decodeText(child.stdout));
    const status = yield* child.exitStatus;
    if (status._tag !== "Exited" || status.code !== 0) {
      return yield* new DiskProbeError();
    }
    return output;
  },
  Effect.scoped,
  Effect.timeout("5 seconds"),
  Effect.mapError(() => new DiskProbeError())
);

const MountRow = Schema.Struct({
  "fs-options": Schema.String,
  uuid: Schema.NullOr(Schema.String),
  "vfs-options": Schema.String,
});
const decodeMount = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      filesystems: Schema.Tuple([MountRow]),
    })
  )
);

const mountInfo = Effect.fnUntraced(
  function* readMountInfo(
    spawner: ChildProcessSpawner["Service"],
    path: string
  ) {
    const output = yield* commandOutput(spawner, "findmnt", [
      "--json",
      "--output",
      "UUID,VFS-OPTIONS,FS-OPTIONS",
      "--mountpoint",
      path,
    ]);
    const {
      filesystems: [row],
    } = yield* decodeMount(output);
    return {
      readOnly: [row["vfs-options"], row["fs-options"]].some((options) =>
        options.split(",").includes("ro")
      ),
      uuid: row.uuid?.trim().toLowerCase() ?? null,
    };
  },
  Effect.mapError(() => new DiskProbeError())
);

const space = Effect.fnUntraced(function* readSpace(
  spawner: ChildProcessSpawner["Service"],
  path: string
) {
  // %S is the fundamental block size (statvfs.f_frsize).
  const output = yield* commandOutput(spawner, "stat", [
    "-f",
    "--format=%S %a %b",
    "--",
    path,
  ]);
  const { blockSize, available, blocks } =
    /^(?<blockSize>[0-9]+) (?<available>-?[0-9]+) (?<blocks>[0-9]+)$/u.exec(
      output.trim()
    )?.groups ?? {};
  if (
    blockSize === undefined ||
    available === undefined ||
    blocks === undefined
  ) {
    return yield* new DiskProbeError();
  }
  return {
    available: BigInt(available),
    blockSize: BigInt(blockSize),
    blocks: BigInt(blocks),
  };
});

export const HostDiskLive = Layer.effect(
  HostDisk,
  Effect.gen(function* makeHostDisk() {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner;
    return HostDisk.of({
      mountInfo: (path) => mountInfo(spawner, path),
      mountKind: (path) => dedicatedMount(fs, path),
      space: (path) => space(spawner, path),
    });
  })
);

export interface Capacity {
  readonly available_bytes: bigint;
  readonly capacity_bytes: bigint;
}

export type StorageResult =
  | { readonly status: "ready" | "pressure"; readonly capacity: Capacity }
  | {
      readonly status:
        | "invalid_mount"
        | "missing_or_root"
        | "wrong_filesystem"
        | "read_only"
        | "unverified";
    };

const normalizeMount = (path: string) => {
  if (!nodePath.isAbsolute(path)) {
    return path;
  }
  const prefix = path.startsWith("//") && !path.startsWith("///") ? "//" : "/";
  return (
    prefix +
    path
      .split("/")
      .filter((part) => part !== "" && part !== ".")
      .join("/")
  );
};

export const evaluate = Effect.fnUntraced(
  function* evaluateStorage(
    path: string,
    expectedUuid: string,
    requiredBytes: bigint
  ) {
    const disk = yield* HostDisk;
    const mount = normalizeMount(path);
    const kind = yield* disk.mountKind(mount);
    if (kind !== "dedicated") {
      return { status: kind } satisfies StorageResult;
    }
    const info = yield* disk.mountInfo(mount);
    if (info.uuid !== expectedUuid) {
      return { status: "wrong_filesystem" } as const;
    }
    if (info.readOnly) {
      return { status: "read_only" } as const;
    }
    const stats = yield* disk.space(mount);
    const available = stats.available * stats.blockSize;
    const capacity = stats.blocks * stats.blockSize;
    if (capacity <= 0n || available < 0n || available > capacity) {
      return { status: "unverified" } as const;
    }
    return {
      capacity: { available_bytes: available, capacity_bytes: capacity },
      status:
        (available - requiredBytes) * 4n >= capacity
          ? ("ready" as const)
          : ("pressure" as const),
    };
  },
  Effect.orElseSucceed(() => ({ status: "unverified" }) as const)
);

export const normalizeUuid = (value: string | undefined) => {
  const hex = value
    ?.replaceAll("urn:", "")
    .replaceAll("uuid:", "")
    .replaceAll(/^[{}]+|[{}]+$/gu, "")
    .replaceAll("-", "")
    .toLowerCase();
  if (hex === undefined || !/^[0-9a-f]{32}$/u.test(hex)) {
    return null;
  }
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

// Keep byte counts exact in the JSON shared with the Python publisher.
export const encodeCapacity = ({ available_bytes, capacity_bytes }: Capacity) =>
  `"available_bytes":${available_bytes},"capacity_bytes":${capacity_bytes}`;

const encodeResult = (result: StorageResult) =>
  "capacity" in result
    ? `{"status":"${result.status}",${encodeCapacity(result.capacity)}}`
    : `{"status":"${result.status}"}`;

export const printStorage = Effect.fnUntraced(function* printStorageResult(
  mount: string,
  uuid: string,
  incomingGb: bigint
) {
  const result = yield* evaluate(mount, uuid, incomingGb * 1_200_000_000n);
  yield* Console.log(encodeResult(result));
  return result.status === "ready" ? 0 : 1;
});
