import type { FleetSnapshotResponse } from "@homelab/api/machines";
import {
  evaluateFleetSnapshot,
  MachineFleetSnapshot,
} from "@homelab/domain/machine-fleet";
import {
  Clock,
  Config,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Option,
  Result,
  Schema,
} from "effect";

import { isPersonalFleet } from "./personal-evidence.ts";
import {
  personalEvidenceOnly,
  personalMaxAgeSeconds,
} from "./personal-scope.ts";

// Whatever age a file declares, it is not current for longer than this. Only the
// development server raises it, for its long-lived checked-in fixture.
export const FleetMaxAgeSeconds = Context.Reference<number>(
  "console/FleetMaxAgeSeconds",
  { defaultValue: () => personalMaxAgeSeconds }
);

const snapshotPath = Config.String("CONSOLE_FLEET_SNAPSHOT_PATH").pipe(
  Config.option
);
const decodeJson = Schema.decodeResult(Schema.fromJsonString(Schema.Unknown));

const decodeSnapshot = Schema.decodeUnknownEffect(MachineFleetSnapshot);

const localPath = (path: string) =>
  path.startsWith("/") &&
  !path.startsWith("//") &&
  !path.includes("://") &&
  !/[\\\p{Cc}]/u.test(path) &&
  !path.split("/").includes("..");

const readSnapshot = Effect.fnUntraced(
  function* (fs: FileSystem.FileSystem, path: string) {
    const info = yield* fs.stat(path);
    if (info.type !== "File" || info.size > 1024n * 1024n) {
      return null;
    }
    return yield* fs.readFileString(path);
  },
  Effect.orElseSucceed(() => null)
);

export const readFleetSnapshot = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  const checkedAt = DateTime.formatIso(DateTime.makeUnsafe(now));
  const unreadable = {
    checkedAt,
    message: "The published fleet snapshot could not be read.",
    snapshot: null,
    status: "unreadable",
  } as const;
  const configured = yield* Effect.result(snapshotPath);
  if (Result.isFailure(configured)) {
    return unreadable;
  }
  if (Option.isNone(configured.success) || configured.success.value === "") {
    return {
      checkedAt,
      message: null,
      snapshot: null,
      status: "unconfigured",
    } as const;
  }
  const path = configured.success.value;
  if (!localPath(path)) {
    return unreadable;
  }
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* readSnapshot(fs, path);
  if (contents === null) {
    return unreadable;
  }
  const malformed = {
    checkedAt,
    message: "The published fleet snapshot did not match the supported format.",
    snapshot: null,
    status: "malformed",
  } as const;
  const parsed = decodeJson(contents);
  if (Result.isFailure(parsed)) {
    return malformed;
  }
  const evaluated = evaluateFleetSnapshot(
    parsed.success,
    now,
    yield* FleetMaxAgeSeconds
  );
  if (evaluated.status === "malformed") {
    return malformed;
  }
  // Checked as published: expiry rewrites the workload states.
  const file = yield* Effect.orDie(decodeSnapshot(parsed.success));
  const { coverage } = file;
  if (
    coverage
      ? !isPersonalFleet({ ...file, coverage }, now)
      : yield* personalEvidenceOnly
  ) {
    return {
      ...malformed,
      message: "The published fleet snapshot is not personal-scoped.",
    };
  }
  return {
    ...evaluated,
    checkedAt,
    message:
      evaluated.status === "stale"
        ? "The published fleet snapshot has expired."
        : null,
  };
}) satisfies Effect.Effect<FleetSnapshotResponse, never, FileSystem.FileSystem>;
