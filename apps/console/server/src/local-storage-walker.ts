import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import { Data, Effect } from "effect";

const MAX_ENTRIES = 20_000;
const MAX_DEPTH = 8;

class LocalStorageReadError extends Data.TaggedError("LocalStorageReadError")<{
  readonly operation: "inspect";
}> {}

export const localIo = <A>(run: () => Promise<A>): Effect.Effect<A | null> =>
  Effect.tryPromise({
    catch: () => new LocalStorageReadError({ operation: "inspect" }),
    try: run,
  }).pipe(Effect.match({ onFailure: () => null, onSuccess: (value) => value }));

export const hasSymlinkComponent = (root: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const parsed = path.parse(root);
    let cursor = parsed.root;
    for (const segment of root.slice(parsed.root.length).split(path.sep)) {
      if (!segment) {
        continue;
      }
      cursor = path.join(cursor, segment);
      const componentPath = cursor;
      const stat = yield* localIo(() => lstat(componentPath, { bigint: true }));
      if (stat === null || stat.isSymbolicLink()) {
        return true;
      }
    }
    return false;
  });

interface ScanBudget {
  entries: number;
  incomplete: boolean;
}

export const scanTree = (
  directory: string,
  device: bigint,
  owner: string,
  seen: Map<string, string>,
  sharedOwners: Set<string>,
  depth: number,
  budget: ScanBudget
): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (depth > MAX_DEPTH || budget.entries >= MAX_ENTRIES) {
      budget.incomplete = true;
      return 0;
    }
    const entries = yield* localIo(() =>
      readdir(directory, { withFileTypes: true })
    );
    if (entries === null) {
      budget.incomplete = true;
      return 0;
    }
    let size = 0;
    for (const entry of entries) {
      if (entry.name === ".git") {
        continue;
      }
      if (budget.entries >= MAX_ENTRIES) {
        budget.incomplete = true;
        break;
      }
      budget.entries += 1;
      const file = path.join(directory, entry.name);
      const stat = yield* localIo(() => lstat(file, { bigint: true }));
      if (stat === null) {
        budget.incomplete = true;
        continue;
      }
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.dev !== device) {
        budget.incomplete = true;
        continue;
      }
      if (stat.isDirectory()) {
        size += yield* scanTree(
          file,
          device,
          owner,
          seen,
          sharedOwners,
          depth + 1,
          budget
        );
        continue;
      }
      if (!stat.isFile()) {
        continue;
      }
      const inode = `${stat.dev}:${stat.ino}`;
      const previousOwner = seen.get(inode);
      if (previousOwner !== undefined) {
        if (previousOwner !== owner) {
          budget.incomplete = true;
          sharedOwners.add(previousOwner);
          sharedOwners.add(owner);
        }
        continue;
      }
      seen.set(inode, owner);
      size += Number(stat.size);
    }
    return size;
  });
