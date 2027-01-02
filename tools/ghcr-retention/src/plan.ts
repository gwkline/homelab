/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { DateTime, Effect, Option, Schema } from "effect";

import type { ContainerPackageVersion } from "../../../packages/github/src/packages.ts";
import { Digest, signatureTag } from "./digest.ts";
import type { RetentionError } from "./errors.ts";
import { retentionError } from "./errors.ts";

const ONE_DAY_MS = 86_400_000;

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

// One version the plan deletes, with the tags it carried so the log can be
// read without another GitHub call.
export const PlannedRemoval = Schema.Struct({
  id: PositiveInt,
  name: Digest,
  tags: Schema.Array(Schema.String),
});
export type PlannedRemoval = typeof PlannedRemoval.Type;

export type PlanOutcome =
  | { readonly _tag: "NoLatest"; readonly packageName: string }
  | {
      readonly _tag: "Planned";
      readonly kept: number;
      readonly packageName: string;
      readonly remove: readonly PlannedRemoval[];
      readonly total: number;
    };

export interface PlanInput {
  readonly keep: number;
  readonly nowMillis: number;
  readonly pinned: readonly Digest[];
  readonly versions: readonly ContainerPackageVersion[];
}

// Reads an image index (or a single-platform manifest) for the children that
// must be kept with the parent digest. The run supplies the live registry;
// a test supplies a script.
export type ManifestChildren = (
  digest: string
) => Effect.Effect<readonly Digest[], RetentionError>;

const tagsOf = (version: ContainerPackageVersion): readonly string[] =>
  version.metadata.container.tags;

export const releaseRevision = (tag: string): string | undefined =>
  /^release-(?<sha>[0-9a-f]{40})(?:-[1-9][0-9]*-[1-9][0-9]*)?$/u.exec(tag)
    ?.groups?.sha;

const createdMillis = (
  version: ContainerPackageVersion
): Effect.Effect<number, RetentionError> => {
  const decoded = Schema.decodeOption(Schema.DateTimeUtcFromString)(
    version.created_at
  );
  return Option.isSome(decoded)
    ? Effect.succeed(DateTime.toEpochMillis(decoded.value))
    : Effect.fail(
        retentionError(
          "decode",
          `${version.name} does not carry an ISO creation time`
        )
      );
};

// The version ids a cosign signature or attestation tag points at. A kept
// digest's signature is a separate version whose tag names the digest; it
// must be kept too, or the kept image loses its verification material.
const signatureAliases = (
  versions: readonly ContainerPackageVersion[],
  digest: Digest
): readonly Digest[] => {
  const needle = signatureTag(digest);
  return versions
    .filter((version) => tagsOf(version).some((tag) => tag.includes(needle)))
    .map((version) => version.name);
};

export const planPackage = (
  packageName: string,
  input: PlanInput,
  manifestChildren: ManifestChildren
): Effect.Effect<PlanOutcome, RetentionError> =>
  Effect.gen(function* planPackageProgram() {
    const { versions } = input;

    // A package with no `latest` is not pruned at all: the script could not
    // tell which build the deployer runs, so it left the package alone
    // rather than guess.
    const latest = versions
      .filter((version) => tagsOf(version).includes("latest"))
      .map((version) => version.name);
    if (latest.length === 0) {
      return { _tag: "NoLatest", packageName };
    }

    // The newest sha-tagged builds, by the same created_at ordering the
    // script's sort used. These are the digests the deployer can be running.
    const newest = [...versions]
      .filter((version) =>
        tagsOf(version).some((tag) => tag.startsWith("sha-"))
      )
      .toSorted((left, right) => {
        if (left.created_at < right.created_at) {
          return 1;
        }
        if (left.created_at > right.created_at) {
          return -1;
        }
        return 0;
      })
      .slice(0, input.keep)
      .map((version) => version.name);

    const buildCache = versions
      .filter((version) => tagsOf(version).includes("buildcache"))
      .map((version) => version.name);
    const releaseMaps = versions
      .filter((version) =>
        tagsOf(version).some((tag) => releaseRevision(tag) !== undefined)
      )
      .map((version) => version.name);
    const roots: Digest[] = [
      ...latest,
      ...newest,
      ...input.pinned,
      ...buildCache,
      ...releaseMaps,
    ];

    // A publish in flight has pushed its digest but not its tag yet; the
    // version is within a day of its creation, so it is still being built.
    const cutoff = input.nowMillis - ONE_DAY_MS;
    for (const version of versions) {
      if ((yield* createdMillis(version)) > cutoff) {
        roots.push(version.name);
      }
    }

    const kept = new Set<Digest>();
    const queue: Digest[] = [...roots];
    while (queue.length > 0) {
      const digest = queue.shift();
      if (digest === undefined || kept.has(digest)) {
        continue;
      }
      kept.add(digest);
      for (const alias of signatureAliases(versions, digest)) {
        queue.push(alias);
      }
      for (const child of yield* manifestChildren(digest)) {
        queue.push(child);
      }
    }

    const remove = versions
      .filter((version) => !kept.has(version.name))
      .map((version) => ({
        id: version.id,
        name: version.name,
        tags: [...tagsOf(version)],
      }));

    return {
      _tag: "Planned",
      kept: kept.size,
      packageName,
      remove,
      total: versions.length,
    };
  });
