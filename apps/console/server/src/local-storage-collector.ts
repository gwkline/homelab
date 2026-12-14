import { lstat, statfs } from "node:fs/promises";
import path from "node:path";

import { Clock, Effect } from "effect";

import {
  hasSymlinkComponent,
  localIo,
  scanTree,
} from "./local-storage-walker.ts";

export interface LocalStorageRoot {
  readonly id: string;
  readonly label: string;
  readonly kind: "directory" | "worktree";
  readonly path: string;
}

export interface LocalStorageSample {
  readonly at: number;
  readonly value: number;
}

export interface LocalStorageMeasurement {
  readonly id: string;
  readonly label: string;
  readonly kind: "filesystem" | "directory" | "worktree";
  readonly capacityBytes: number | null;
  readonly usedBytes: number | null;
  readonly freeBytes: number | null;
  readonly samples: readonly LocalStorageSample[];
  readonly complete: boolean;
}

export interface LocalStorageSnapshot {
  readonly state: "unconfigured" | "available" | "partial";
  readonly observedAt: number | null;
  readonly physicalDevices: "unsupported";
  readonly measurements: readonly LocalStorageMeasurement[];
}

// This source allowlist stays empty until exact roots and mount permissions are reviewed.
const LOCAL_STORAGE_ROOTS: readonly LocalStorageRoot[] = [];

const MAX_SAMPLES = 121;
const MAX_ROOTS = 16;

const overlaps = (left: string, right: string): boolean => {
  const relative = path.relative(left, right);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== "..")
  );
};

const nestedRoots = (roots: readonly LocalStorageRoot[]): boolean =>
  roots.some((left, leftIndex) =>
    roots.some(
      (right, rightIndex) =>
        leftIndex !== rightIndex &&
        (overlaps(path.resolve(left.path), path.resolve(right.path)) ||
          overlaps(path.resolve(right.path), path.resolve(left.path)))
    )
  );

const incompleteRoot = (root: LocalStorageRoot): LocalStorageMeasurement => ({
  capacityBytes: null,
  complete: false,
  freeBytes: null,
  id: root.id,
  kind: root.kind,
  label: root.label,
  samples: [],
  usedBytes: null,
});

const scanRoot = (
  root: LocalStorageRoot,
  at: number,
  seen: Map<string, string>,
  sharedOwners: Set<string>
): Effect.Effect<{
  readonly directory: LocalStorageMeasurement;
  readonly filesystem: LocalStorageMeasurement | null;
  readonly filesystemKey: string | null;
}> =>
  Effect.gen(function* () {
    if (yield* hasSymlinkComponent(root.path)) {
      return {
        directory: incompleteRoot(root),
        filesystem: null,
        filesystemKey: null,
      };
    }
    const rootStat = yield* localIo(() => lstat(root.path, { bigint: true }));
    if (rootStat === null || !rootStat.isDirectory()) {
      return {
        directory: incompleteRoot(root),
        filesystem: null,
        filesystemKey: null,
      };
    }
    const filesystem = yield* localIo(() =>
      statfs(root.path, { bigint: true })
    );
    if (filesystem === null) {
      return {
        directory: incompleteRoot(root),
        filesystem: null,
        filesystemKey: null,
      };
    }

    const blockSize = Number(filesystem.bsize);
    const capacity = Number(filesystem.blocks) * blockSize;
    const free = Number(filesystem.bfree) * blockSize;
    const valid =
      Number.isSafeInteger(capacity) &&
      Number.isSafeInteger(free) &&
      capacity >= free;
    const filesystemMeasurement: LocalStorageMeasurement = {
      capacityBytes: valid ? capacity : null,
      complete: valid,
      freeBytes: valid ? free : null,
      id: "",
      kind: "filesystem",
      label: "Observed filesystem",
      samples: [],
      usedBytes: valid ? capacity - free : null,
    };
    const budget = { entries: 0, incomplete: false };
    const used = yield* scanTree(
      root.path,
      rootStat.dev,
      root.id,
      seen,
      sharedOwners,
      0,
      budget
    );
    const complete = !budget.incomplete && Number.isSafeInteger(used);
    return {
      directory: {
        capacityBytes: null,
        complete,
        freeBytes: null,
        id: root.id,
        kind: root.kind,
        label: root.label,
        samples: complete ? [{ at, value: used }] : [],
        usedBytes: complete ? used : null,
      },
      filesystem: filesystemMeasurement,
      filesystemKey: String(rootStat.dev),
    };
  });

/** Scan only trusted roots passed by an internal caller; output contains no paths. */
export const collectLocalStorage = (
  roots: readonly LocalStorageRoot[] = LOCAL_STORAGE_ROOTS,
  at?: number
): Effect.Effect<LocalStorageSnapshot> => {
  if (roots.length === 0) {
    return Effect.succeed({
      measurements: [],
      observedAt: null,
      physicalDevices: "unsupported",
      state: "unconfigured",
    });
  }
  if (roots.length > MAX_ROOTS) {
    return Effect.succeed({
      measurements: [
        {
          ...incompleteRoot({
            id: "root-limit",
            kind: "directory",
            label: "Root limit exceeded",
            path: "",
          }),
        },
      ],
      observedAt: null,
      physicalDevices: "unsupported",
      state: "partial",
    });
  }
  const ids = new Set<string>();
  const safeRoots = roots.map((root, index) => {
    const idValid = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(root.id);
    const labelValid = /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,79}$/u.test(root.label);
    const id =
      idValid && !root.id.startsWith("filesystem-") && !ids.has(root.id)
        ? root.id
        : `root-${index + 1}`;
    ids.add(id);
    return {
      ...root,
      id,
      label: labelValid ? root.label : `Configured root ${index + 1}`,
      path: path.resolve(root.path),
    };
  });
  if (nestedRoots(safeRoots)) {
    return Effect.succeed({
      measurements: safeRoots.map(incompleteRoot),
      observedAt: null,
      physicalDevices: "unsupported",
      state: "partial",
    });
  }

  return Effect.gen(function* () {
    const observedAt = at ?? (yield* Clock.currentTimeMillis);
    const seen = new Map<string, string>();
    const sharedOwners = new Set<string>();
    const filesystems = new Map<string, LocalStorageMeasurement>();
    const measurements = yield* Effect.forEach(
      safeRoots,
      (root) => scanRoot(root, observedAt, seen, sharedOwners),
      { concurrency: 1 }
    );
    const directories = measurements.map(({ directory }) =>
      sharedOwners.has(directory.id)
        ? { ...directory, complete: false, samples: [], usedBytes: null }
        : directory
    );
    for (const { filesystem, filesystemKey } of measurements) {
      if (filesystem === null || filesystemKey === null) {
        continue;
      }
      const device = filesystemKey;
      if (!filesystems.has(device)) {
        filesystems.set(device, {
          ...filesystem,
          id: `filesystem-${filesystems.size + 1}`,
        });
      }
    }

    const combined = [...filesystems.values(), ...directories].map(
      (measurement) =>
        sharedOwners.has(measurement.id)
          ? { ...measurement, complete: false, samples: [], usedBytes: null }
          : measurement
    );
    return {
      measurements: combined,
      observedAt,
      physicalDevices: "unsupported",
      state: combined.every(({ complete }) => complete)
        ? "available"
        : "partial",
    };
  });
};

export const changeBetween = (
  first: LocalStorageSample | null | undefined,
  last: LocalStorageSample | null | undefined
): { readonly bytes: number; readonly percent: number | null } | undefined =>
  first === null || first === undefined || last === null || last === undefined
    ? undefined
    : {
        bytes: last.value - first.value,
        percent:
          first.value > 0
            ? ((last.value - first.value) / first.value) * 100
            : null,
      };

export const appendLocalStorageSample = (
  samples: readonly LocalStorageSample[],
  next: LocalStorageSample
): readonly LocalStorageSample[] =>
  Number.isSafeInteger(next.at) &&
  Number.isSafeInteger(next.value) &&
  next.value >= 0
    ? [...samples.filter(({ at }) => at !== next.at), next]
        .toSorted((left, right) => left.at - right.at)
        .slice(-MAX_SAMPLES)
    : samples;
