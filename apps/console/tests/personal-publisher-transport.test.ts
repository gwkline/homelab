// @effect-diagnostics asyncFunction:off
import { PassThrough } from "node:stream";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, DateTime, Effect, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeEach, expect, vi } from "vitest";

import { readFleetSnapshot } from "../server/src/fleet-snapshot.ts";
import {
  OverviewEvidenceLive,
  OverviewEvidenceSource,
  emptyOverviewEvidence,
} from "../server/src/overview-evidence-rpc.ts";

// Replaces every way the live inputs reach outside the process.
const io = vi.hoisted(() => {
  const files: string[] = [];
  const requests: string[] = [];
  return { files, requests };
});

vi.mock("node:fs/promises", async (original) => ({
  ...(await original()),
  readFile: vi.fn((path: unknown) => {
    io.files.push(String(path));
    return Promise.resolve("synthetic");
  }),
}));

vi.mock("node:https", async (original) => ({
  ...(await original()),
  request: vi.fn(
    (
      url: string,
      { method }: { method: string },
      reply: (response: unknown) => void
    ) => {
      io.requests.push(`${method} ${url}`);
      return Object.assign(new PassThrough(), {
        end: () =>
          reply(
            Object.assign(new PassThrough(), {
              statusCode: method === "PATCH" ? 200 : 403,
            })
          ),
      });
    }
  ),
}));

const fetched = vi.fn<typeof fetch>();
vi.stubGlobal("fetch", fetched);

// Test files share a worker, so the publisher is re-evaluated against these
// mocks and dropped again for the files that follow.
vi.resetModules();
const { runPersonalPublisher } =
  await import("../server/src/personal-publisher.ts");

afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

beforeEach(() => {
  io.files.length = 0;
  io.requests.length = 0;
  fetched.mockClear();
});

const env = (values: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromUnknown(values));

const api = "https://kubernetes.default.svc";
const workloads = [
  "deployments/console",
  "statefulsets/executor",
  "statefulsets/hermes",
  "statefulsets/t3code",
].map((name) => `GET ${api}/apis/apps/v1/namespaces/agents/${name}`);
const schedules = [
  "agents/cronjobs/executor-backup",
  "database/cronjobs/pg-backup",
  "database/cronjobs/pg-restore-drill",
  "backup/cronjobs/nas-backup",
  "backup/cronjobs/nas-backup-verify",
  "backup/cronjobs/nas-restore-drill",
].map((path) => `GET ${api}/apis/batch/v1/namespaces/${path}`);
const patch = (name: string) =>
  `PATCH ${api}/api/v1/namespaces/agents/configmaps/${name}`;

for (const [publisher, expected] of [
  [
    "overview",
    [...workloads, ...schedules, patch("console-overview-evidence")],
  ],
  ["fleet", [...workloads, patch("console-fleet-snapshot")]],
] as const) {
  it.effect(`${publisher} touches nothing live without the scope`, () =>
    Effect.gen(function* () {
      yield* runPersonalPublisher(publisher);
      expect([io.files, io.requests, fetched.mock.calls]).toEqual([[], [], []]);
    }).pipe(Effect.provide(env({})))
  );

  it.effect(`${publisher} sends only named reads and its own patch`, () =>
    Effect.gen(function* () {
      yield* runPersonalPublisher(publisher);
      expect(io.requests.toSorted()).toEqual(expected.toSorted());
      expect(fetched).not.toHaveBeenCalled();
    }).pipe(Effect.provide(env({ CONSOLE_PUBLISH_SCOPE: "personal" })))
  );
}

const at = "2026-12-30T12:00:00.000Z";
const coverage = { observedAt: at, scope: "personal", workloads: [] };
const fleet = {
  generatedAt: at,
  hosts: [],
  maxAgeSeconds: 900,
  schemaVersion: "1",
};

const published = (value: object) => JSON.stringify(value);

const readBoth = (tag: object, restriction: string | undefined) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(at).epochMilliseconds);
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const empty = emptyOverviewEvidence(at);
    yield* fs.writeFileString(
      `${dir}/overview.json`,
      published({
        ...empty,
        ...tag,
        deploy: { ...empty.deploy, deployedRevision: "from-the-file" },
      })
    );
    yield* fs.writeFileString(
      `${dir}/fleet.json`,
      published({ ...fleet, ...tag })
    );
    const config = env({
      CONSOLE_FLEET_SNAPSHOT_PATH: `${dir}/fleet.json`,
      CONSOLE_OVERVIEW_EVIDENCE_PATH: `${dir}/overview.json`,
      ...(restriction !== undefined && {
        CONSOLE_PERSONAL_EVIDENCE_ONLY: restriction,
      }),
    });
    const overview = yield* OverviewEvidenceSource.use(({ read }) => read).pipe(
      Effect.provide(OverviewEvidenceLive.pipe(Layer.provide(config)))
    );
    const snapshot = yield* readFleetSnapshot.pipe(Effect.provide(config));
    return {
      fleet: snapshot.status,
      revision: overview.deploy.deployedRevision,
    };
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

const rejected = { fleet: "malformed", revision: null };
const accepted = { fleet: "ok", revision: "from-the-file" };

it.effect.each([
  { expected: rejected, restriction: "true", tag: {} },
  { expected: rejected, restriction: "unclear", tag: {} },
  {
    expected: rejected,
    restriction: "true",
    tag: { coverage: { ...coverage, scope: "work" } },
  },
  { expected: accepted, restriction: "true", tag: { coverage } },
  { expected: accepted, restriction: undefined, tag: {} },
])(
  "reads a fresh snapshot with restriction $restriction and $tag",
  ({ expected, restriction, tag }) =>
    Effect.gen(function* () {
      expect(yield* readBoth(tag, restriction)).toEqual(expected);
    })
);
