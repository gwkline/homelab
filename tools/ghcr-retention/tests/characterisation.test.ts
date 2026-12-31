/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
import { it } from "@effect/vitest";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { GitHubFake } from "../../../packages/github/src/client/fake.ts";
import type { ContainerPackageVersion } from "../../../packages/github/src/packages.ts";
import type { Digest } from "../src/digest.ts";
import { retentionError } from "../src/errors.ts";
import { RegistryFake } from "../src/fake.ts";
import type { ManifestChildren } from "../src/plan.ts";
import { planPackage } from "../src/plan.ts";
import { formatOutcomeLine } from "../src/report.ts";
import { runRetention } from "../src/run.ts";
import golden from "./legacy-plan.golden.json" with { type: "json" };

const NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-10T00:00:00Z"));

const digest = (n: number): Digest =>
  `sha256:${n.toString(16).padStart(64, "0")}`;

const version = (
  id: number,
  name: Digest,
  createdAt: string,
  tags: readonly string[]
): ContainerPackageVersion => ({
  created_at: createdAt,
  html_url: null,
  id,
  metadata: { container: { tags: [...tags] }, package_type: "container" },
  name,
  updated_at: createdAt,
  url: `https://api.github.com/versions/${id}`,
});

const latest = digest(1);
const shaNewest = digest(2);
const shaSecond = digest(3);
const shaThird = digest(4);
const pinned = digest(5);
const recent = digest(6);
const signature = digest(7);
const attestation = digest(8);
const child = digest(9);
const stale = digest(10);

const versions: readonly ContainerPackageVersion[] = [
  version(1, latest, "2026-12-01T00:00:00Z", ["latest"]),
  version(2, shaNewest, "2026-12-09T00:00:00Z", ["sha-b"]),
  version(3, shaSecond, "2026-12-08T00:00:00Z", ["sha-c"]),
  version(4, shaThird, "2026-12-07T00:00:00Z", ["sha-d"]),
  version(5, pinned, "2026-12-01T00:00:00Z", ["sha-e"]),
  version(6, recent, "2026-12-09T18:00:00Z", ["nightly"]),
  version(7, signature, "2026-11-01T00:00:00Z", [
    `sha256-${latest.slice("sha256:".length)}.sig`,
  ]),
  version(8, attestation, "2026-11-01T00:00:00Z", [
    `sha256-${latest.slice("sha256:".length)}.att`,
  ]),
  version(9, child, "2026-11-01T00:00:00Z", []),
  version(10, stale, "2026-12-06T00:00:00Z", ["sha-j"]),
];

const manifestChildren: ManifestChildren = (input) =>
  Effect.succeed(input === latest ? [child] : []);

// The golden captures the legacy command's stdout and fake gh DELETE calls
// for this catalogue, with mock git, gh, curl and date commands.
it.effect("dry run and opt-in deletion match the legacy command", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    for (const del of [false, true]) {
      const git = makeProcessScript();
      for (const stdout of [
        "https://github.com/gwkline/homelab\n",
        "apps/console/Dockerfile\napps/factory/test/Dockerfile\nimages/test/Dockerfile\n",
        `ghcr.io/gwkline/homelab/console@${pinned}\n`,
      ]) {
        git.results.push({ command: "git", exitCode: 0, stderr: "", stdout });
      }
      const deletes: string[] = [];
      let listings = 0;
      const outcome = yield* runRetention({ delete: del, keep: 2 }).pipe(
        Effect.provide(
          Layer.mergeAll(
            makeProcessFake(git),
            GitHubFake((request) => {
              if (request.method === "DELETE") {
                assert.equal(listings, 13);
                deletes.push(request.path);
                return Effect.succeed({ status: 204 });
              }
              if (request.path === "/users/gwkline") {
                return Effect.succeed({
                  body: { type: "Organization" },
                  status: 200,
                });
              }
              listings += 1;
              if (request.path.includes("homelab%2Fconsole/")) {
                // The legacy command read every page, even beyond the
                // shared GitHub client's default cap of ten.
                return Effect.succeed({
                  body: listings === 11 ? versions : [],
                  nextPageUrl:
                    listings < 11
                      ? `${request.path.split("?")[0]}?page=${listings + 1}`
                      : null,
                  status: 200,
                });
              }
              return Effect.succeed({
                body: [],
                status: 200,
              });
            }),
            RegistryFake((_repository, input) =>
              input === latest ? [child] : []
            )
          )
        )
      );
      assert.deepEqual(
        { deletes, lines: outcome.lines },
        del ? golden.deleteRun : golden.dryRun
      );
    }
  })
);

it.effect(
  "the port keeps latest, the newest sha builds, pinned, recent, signatures and children",
  () =>
    Effect.gen(function* () {
      const outcome = yield* planPackage(
        "homelab/panel",
        {
          keep: 2,
          nowMillis: NOW,
          pinned: [pinned],
          versions,
        },
        manifestChildren
      );
      assert.equal(outcome._tag, "Planned");
      if (outcome._tag !== "Planned") {
        return;
      }
      assert.equal(outcome.total, versions.length);
      // latest, two newest sha, pinned, one recent, the .sig and .att
      // versions, and the platform child of latest.
      assert.equal(outcome.kept, 8);
      assert.deepEqual(
        outcome.remove.map((entry) => entry.name),
        [shaThird, stale]
      );
      // The old script deleted version ids 4 and 10 for this catalogue.
      assert.deepEqual(
        outcome.remove.map((entry) => entry.id),
        [4, 10]
      );
      assert.equal(
        formatOutcomeLine(outcome),
        "homelab/panel: 10 versions, keep 8, delete 2"
      );
    })
);

it.effect(
  "a release map and its platform child survive the one-day grace period",
  () =>
    Effect.gen(function* () {
      const release = digest(11);
      const date = "2026-12-01T00:00:00Z";
      const outcome = yield* planPackage(
        "homelab/ops",
        {
          keep: 1,
          nowMillis: NOW,
          pinned: [],
          versions: [
            version(1, latest, date, ["latest"]),
            version(2, shaNewest, date, ["sha-aaaaaaa"]),
            version(9, child, date, []),
            version(10, stale, date, ["release-candidate"]),
            version(11, release, date, [`release-${"a".repeat(40)}`]),
          ],
        },
        (input) => Effect.succeed(input === release ? [child] : [])
      );
      assert.equal(outcome._tag, "Planned");
      if (outcome._tag === "Planned") {
        assert.deepEqual(
          outcome.remove.map((entry) => entry.id),
          [10]
        );
      }
    })
);

it.effect("a package without a latest tag is left alone", () =>
  Effect.gen(function* () {
    const outcome = yield* planPackage(
      "homelab/panel",
      {
        keep: 2,
        nowMillis: NOW,
        pinned: [pinned],
        versions: [version(1, shaNewest, "2026-12-09T00:00:00Z", ["sha-a"])],
      },
      () => Effect.succeed([])
    );
    assert.deepEqual(outcome, {
      _tag: "NoLatest",
      packageName: "homelab/panel",
    });
  })
);

it.effect(
  "keeps the active build cache but prunes expired cache versions",
  () =>
    Effect.gen(function* () {
      const createdAt = "2026-12-01T00:00:00Z";
      const outcome = yield* planPackage(
        "homelab/panel",
        {
          keep: 1,
          nowMillis: NOW,
          pinned: [],
          versions: [
            version(1, latest, createdAt, ["latest"]),
            version(2, shaNewest, createdAt, ["sha-b"]),
            version(3, digest(11), createdAt, ["buildcache"]),
            version(4, digest(12), createdAt, []),
            version(5, digest(13), createdAt, ["buildcache-old"]),
          ],
        },
        () => Effect.succeed([])
      );
      assert.equal(outcome._tag, "Planned");
      if (outcome._tag === "Planned") {
        assert.equal(outcome.kept, 3);
        assert.deepEqual(
          outcome.remove.map(({ id }) => id),
          [4, 5]
        );
      }
    })
);

it.effect("cannot plan deletion if the active build cache cannot be read", () =>
  Effect.gen(function* () {
    const buildCache = digest(11);
    const failure = retentionError(
      "registry",
      "cannot read the cache manifest"
    );
    const outcome = yield* Effect.flip(
      planPackage(
        "homelab/panel",
        {
          keep: 1,
          nowMillis: NOW,
          pinned: [],
          versions: [
            version(1, latest, "2026-12-01T00:00:00Z", ["latest"]),
            version(2, buildCache, "2026-12-01T00:00:00Z", ["buildcache"]),
          ],
        },
        (input) =>
          input === buildCache ? Effect.fail(failure) : Effect.succeed([])
      )
    );
    assert.equal(outcome, failure);
  })
);

it.effect("a version created in the last day is kept even without a tag", () =>
  Effect.gen(function* () {
    const outcome = yield* planPackage(
      "homelab/panel",
      {
        keep: 0,
        nowMillis: NOW,
        pinned: [],
        versions: [
          version(1, latest, "2026-12-01T00:00:00Z", ["latest"]),
          version(2, recent, "2026-12-09T23:59:59Z", []),
        ],
      },
      () => Effect.succeed([])
    );
    assert.equal(outcome._tag, "Planned");
    if (outcome._tag === "Planned") {
      assert.deepEqual(outcome.remove, []);
    }
  })
);
