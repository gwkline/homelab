import { Process } from "@homelab/process/process";
import { Clock, Effect } from "effect";

import type { GitHub } from "../../../packages/github/src/client/github.ts";
import {
  deleteContainerVersion,
  getOwnerKind,
  listContainerVersions,
} from "../../../packages/github/src/packages.ts";
import type { RetentionSettings } from "./config.ts";
import type { RetentionError } from "./errors.ts";
import { retentionError } from "./errors.ts";
import { ownerFromRemote } from "./owner.ts";
import { discoverPackages } from "./packages.ts";
import { parsePinned, pinnedPattern } from "./pinned.ts";
import type { PlanOutcome, PlannedRemoval } from "./plan.ts";
import { planPackage, releaseRevision } from "./plan.ts";
import { Registry } from "./registry.ts";
import { formatDeletedLine, formatOutcomeLine } from "./report.ts";

export interface RetentionOutcome {
  readonly lines: readonly string[];
}

interface PendingDeletion {
  readonly packageName: string;
  readonly remove: readonly PlannedRemoval[];
}

const gitFailure = (message: string): RetentionError =>
  retentionError("git", message);

// `git grep` exits 1 when nothing matches, which is a legitimate answer for a
// checkout with no pinned digests; any other non-zero exit is a broken
// checkout. `git remote` and `git ls-files` must succeed.
const gitOutput = (
  process: Process["Service"],
  args: readonly string[],
  allowNoMatch: boolean
): Effect.Effect<string, RetentionError> =>
  Effect.gen(function* gitOutputProgram() {
    const result = yield* process
      .run({ args, command: "git" })
      .pipe(Effect.mapError(() => gitFailure("git could not be started")));
    if (result.exitCode === 0) {
      return result.stdout;
    }
    if (allowNoMatch && result.exitCode === 1) {
      return "";
    }
    return yield* gitFailure(
      `git ${args[0] ?? "command"} exited with code ${result.exitCode}`
    );
  });

const githubFailure = (): RetentionError =>
  retentionError("github", "the GitHub package query failed");

const registryFailure = (): RetentionError =>
  retentionError("registry", "cannot read the GHCR manifests");

const planLines = (
  outcome: PlanOutcome
): { readonly line: string; readonly pending: PendingDeletion | null } => ({
  line: formatOutcomeLine(outcome),
  pending:
    outcome._tag === "Planned"
      ? { packageName: outcome.packageName, remove: outcome.remove }
      : null,
});

export const runRetention = (
  settings: RetentionSettings
): Effect.Effect<
  RetentionOutcome,
  RetentionError,
  Process | GitHub | Registry
> =>
  Effect.gen(function* runRetentionProgram() {
    const process = yield* Process;
    const registry = yield* Registry;

    const remote = yield* gitOutput(
      process,
      ["remote", "get-url", "origin"],
      false
    );
    const owner = yield* ownerFromRemote(remote);
    const ownerKind = yield* getOwnerKind({ owner }).pipe(
      Effect.mapError(githubFailure)
    );

    const files = (yield* gitOutput(process, ["ls-files"], false)).split("\n");
    const packages = discoverPackages(files);

    const pinnedText = yield* gitOutput(
      process,
      ["grep", "-hoE", pinnedPattern(owner)],
      true
    );
    const pinned = [...parsePinned(pinnedText, owner)];
    const listVersions = (packageName: string) =>
      listContainerVersions({
        maxPages: Number.POSITIVE_INFINITY,
        owner,
        ownerKind,
        packageName,
        perPage: 100,
      }).pipe(Effect.mapError(githubFailure));
    const opsPackage = "homelab/ops";
    const ops = packages.includes(opsPackage)
      ? yield* listVersions(opsPackage)
      : undefined;
    for (const version of ops?.items ?? []) {
      const revisions = new Set(
        version.metadata.container.tags
          .map(releaseRevision)
          .filter((revision) => revision !== undefined)
      );
      for (const revision of revisions) {
        pinned.push(
          ...(yield* registry
            .releasePins(`${owner}/${opsPackage}`, version.name, revision)
            .pipe(Effect.mapError(registryFailure)))
        );
      }
    }

    const nowMillis = yield* Clock.currentTimeMillis;
    const lines: string[] = [];
    const pending: PendingDeletion[] = [];

    // Every package is planned before the first delete, so a packaged
    // failure leaves GHCR untouched rather than half-pruned.
    for (const packageName of packages) {
      const listed =
        packageName === opsPackage && ops
          ? ops
          : yield* listVersions(packageName);
      const packagePins = pinned
        .filter((entry) => entry.package === packageName)
        .map((entry) => entry.digest);
      const outcome = yield* planPackage(
        packageName,
        {
          keep: settings.keep,
          nowMillis,
          pinned: packagePins,
          versions: listed.items,
        },
        (digest) =>
          registry
            .manifestChildren(`${owner}/${packageName}`, digest)
            .pipe(Effect.mapError(registryFailure))
      );
      const planned = planLines(outcome);
      lines.push(planned.line);
      if (planned.pending !== null) {
        pending.push(planned.pending);
      }
    }

    if (settings.delete) {
      for (const target of pending) {
        for (const version of target.remove) {
          yield* deleteContainerVersion({
            owner,
            ownerKind,
            packageName: target.packageName,
            versionId: version.id,
          }).pipe(Effect.mapError(githubFailure));
        }
        lines.push(formatDeletedLine(target.packageName, target.remove.length));
      }
    }

    return { lines };
  });
