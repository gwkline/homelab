/* eslint-disable func-names -- Effect test bodies are generator functions; the enclosing it() title names them. */
// Characterisation of scripts/ghcr-retention.sh before the port. No test
// file existed for the shell script, so these assertions pin the rules it
// applied and the plan it printed; then the same catalogue is run through the
// new planner. The source is read at its old path so a change to the script
// that the port did not follow fails here.
import { readFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { assert } from "vitest";

import type { ContainerPackageVersion } from "../../../packages/github/src/packages.ts";
import type { Digest } from "../src/digest.ts";
import type { ManifestChildren } from "../src/plan.ts";
import { planPackage } from "../src/plan.ts";
import { formatPlanLine } from "../src/report.ts";

const oldSource = readFileSync(
  path.join(import.meta.dirname, "../../../scripts/ghcr-retention.sh"),
  "utf-8"
);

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

it("the old script still states every keep rule the port implements", () => {
  assert.include(oldSource, 'KEEP="${KEEP:-20}"');
  assert.include(
    oldSource,
    "apps/*/Dockerfile apps/factory/*/Dockerfile images/*/Dockerfile"
  );
  assert.include(oldSource, "the version tagged `latest`");
  assert.include(oldSource, "newest $KEEP `sha-` tagged versions");
  assert.include(oldSource, "every digest pinned in the repo");
  assert.include(oldSource, "every version pushed in the last day");
  assert.include(
    oldSource,
    "the cosign signature and attestation tags of each kept digest"
  );
  assert.include(oldSource, "every manifest a kept version references");
  assert.include(oldSource, "no latest tag; leaving it alone");
  assert.include(
    oldSource,
    "https://ghcr.io/token?scope=repository:${owner}/${pkg}:pull"
  );
  assert.include(
    oldSource,
    "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json"
  );
});

it("the old script plans before it deletes anything", () => {
  assert.include(oldSource, "$delete || exit 0");
  assert.include(oldSource, "Every package is planned before the first");
});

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
        formatPlanLine(
          outcome.packageName,
          outcome.total,
          outcome.kept,
          outcome.remove.length
        ),
        "homelab/panel: 10 versions, keep 8, delete 2"
      );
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
