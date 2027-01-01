import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";

import { pinnedClock } from "../server/src/dev-clock.ts";
import {
  FleetMaxAgeSeconds,
  readFleetSnapshot,
} from "../server/src/fleet-snapshot.ts";

const now = "2026-12-03T10:00:00Z";
const fixturePath = fileURLToPath(
  new URL("../fixtures/fleet-snapshot.json", import.meta.url)
);

const readSnapshot = (snapshotPath?: string) =>
  readFleetSnapshot.pipe(
    Effect.provide(
      Layer.mergeAll(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            CONSOLE_PERSONAL_EVIDENCE_ONLY: "false",
            ...(snapshotPath !== undefined && {
              CONSOLE_FLEET_SNAPSHOT_PATH: snapshotPath,
            }),
          })
        ),
        Layer.succeed(Clock.Clock, pinnedClock(now)),
        // As the development server does for this long-lived fixture.
        Layer.succeed(FleetMaxAgeSeconds, Number.POSITIVE_INFINITY)
      )
    )
  );

const testFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const fixture = yield* fs.readFileString(fixturePath);
  const directory = yield* fs.makeTempDirectoryScoped({
    prefix: "console-fleet-",
  });
  return { fs, fixture, directory, file: path.join(directory, "fleet.json") };
});

const provideFilesystem = Effect.provide(NodeFileSystem.layer);

it.effect(
  "reads a real synthetic snapshot and re-reads it after a publisher update",
  () =>
    Effect.gen(function* () {
      const { fs, fixture, file } = yield* testFixture;
      yield* fs.writeFileString(file, fixture);
      const result = yield* readSnapshot(file);
      expect(result).toMatchObject({
        checkedAt: "2026-12-03T10:00:00.000Z",
        message: null,
        status: "ok",
      });
      expect(result.snapshot?.hosts.map(({ id }) => id)).toEqual([
        "server",
        "agent-1",
        "agent-2",
        "pending-desktop",
      ]);
      yield* fs.writeFileString(file, fixture.replace("315360000", "60"));
      expect(yield* readSnapshot(file)).toMatchObject({ status: "stale" });
      yield* fs.writeFileString(file, fixture);
      expect(yield* readSnapshot(file)).toMatchObject({ status: "ok" });
    }).pipe(provideFilesystem)
);

it.effect("does not expose malformed JSON or schema errors", () =>
  Effect.gen(function* () {
    const { fs, fixture, file } = yield* testFixture;
    for (const input of [
      "{",
      fixture.replace("Synthetic GPU", "password=synthetic"),
    ]) {
      yield* fs.writeFileString(file, input);
      expect(yield* readSnapshot(file)).toEqual({
        checkedAt: "2026-12-03T10:00:00.000Z",
        message:
          "The published fleet snapshot did not match the supported format.",
        snapshot: null,
        status: "malformed",
      });
    }
  }).pipe(provideFilesystem)
);

it.effect(
  "distinguishes a missing publisher from an unreadable file or disallowed path",
  () =>
    Effect.gen(function* () {
      const { fs, fixture, directory, file } = yield* testFixture;
      yield* fs.writeFileString(file, fixture);
      for (const snapshotPath of [
        `${file}.missing`,
        `${directory}/../${path.basename(directory)}/fleet.json`,
        directory,
        "https://publisher.invalid/fleet.json",
      ]) {
        expect(yield* readSnapshot(snapshotPath)).toMatchObject({
          message: "The published fleet snapshot could not be read.",
          snapshot: null,
          status: "unreadable",
        });
      }
      expect(yield* readSnapshot()).toEqual({
        checkedAt: "2026-12-03T10:00:00.000Z",
        message: null,
        snapshot: null,
        status: "unconfigured",
      });
      expect(yield* readSnapshot("")).toEqual(yield* readSnapshot());
    }).pipe(provideFilesystem)
);
