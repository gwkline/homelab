import { NodeFileSystem } from "@effect/platform-node";
import {
  ConfigProvider,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";

import { readFleetSnapshot } from "../../server/src/fleet-snapshot.ts";
import {
  OverviewEvidenceLive,
  OverviewEvidenceSource,
} from "../../server/src/overview-evidence-rpc.ts";
import {
  collectPersonalFleet,
  collectPersonalOverview,
} from "../../server/src/personal-publisher.ts";
import { personalInput } from "./personal-input.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const at = "2026-12-30T12:00:00.000Z";
export const later = (seconds: number) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(at), { seconds }));

export const written = (...failed: string[]) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(at).epochMilliseconds);
    const input = personalInput(at, ...failed);
    return {
      fleet: yield* collectPersonalFleet(input),
      overview: yield* collectPersonalOverview(input),
    };
  });
export type Written = Effect.Success<ReturnType<typeof written>>;

export const readFiles = (
  { fleet, overview }: { fleet: object; overview: object },
  restriction: string | undefined,
  readAt = at
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(readAt).epochMilliseconds);
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/overview.json`, encodeJson(overview));
    yield* fs.writeFileString(`${dir}/fleet.json`, encodeJson(fleet));
    const config = ConfigProvider.layer(
      ConfigProvider.fromUnknown({
        CONSOLE_FLEET_SNAPSHOT_PATH: `${dir}/fleet.json`,
        CONSOLE_OVERVIEW_EVIDENCE_PATH: `${dir}/overview.json`,
        ...(restriction !== undefined && {
          CONSOLE_PERSONAL_EVIDENCE_ONLY: restriction,
        }),
      })
    );
    const evidence = yield* OverviewEvidenceSource.use(({ read }) => read).pipe(
      Effect.provide(OverviewEvidenceLive.pipe(Layer.provide(config)))
    );
    const snapshot = yield* readFleetSnapshot.pipe(Effect.provide(config));
    return {
      fleet: snapshot.status,
      // Only an accepted file carries dataset values; a rejected one is blank.
      overview: evidence.datasets.some(({ backup }) => backup.note !== null),
    };
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

export const rejected = { fleet: "malformed", overview: false };
export const accepted = { fleet: "ok", overview: true };
