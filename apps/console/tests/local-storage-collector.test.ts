import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Data, Effect } from "effect";
import { assert } from "vitest";

import {
  appendLocalStorageSample,
  changeBetween,
  collectLocalStorage,
} from "../server/src/local-storage-collector.ts";

class LocalStorageFixtureError extends Data.TaggedError(
  "LocalStorageFixtureError"
)<{
  readonly operation: "fixture";
}> {}

const io = <A>(
  run: () => Promise<A>
): Effect.Effect<A, LocalStorageFixtureError> =>
  Effect.tryPromise({
    try: run,
    catch: () => new LocalStorageFixtureError({ operation: "fixture" }),
  });

const withTemp = <A, E, R>(
  use: (root: string) => Effect.Effect<A, E, R>
): Effect.Effect<A, LocalStorageFixtureError | E, R> =>
  Effect.acquireUseRelease(
    io(() => mkdtemp(path.join(tmpdir(), "console-disk-fixture-"))),
    use,
    (root) =>
      Effect.ignore(io(() => rm(root, { force: true, recursive: true })))
  );

it.effect(
  "keeps the collector disabled when the reviewed root allowlist is empty",
  () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* collectLocalStorage(), {
        measurements: [],
        observedAt: null,
        physicalDevices: "unsupported",
        state: "unconfigured",
      });
    })
);

it.effect(
  "measures only synthetic roots without following links or counting Git objects",
  () =>
    withTemp((temporary) =>
      Effect.gen(function* () {
        const root = path.join(temporary, "tree");
        const git = path.join(root, ".git");
        const outside = path.join(temporary, "outside-secret-name");
        yield* io(() => mkdir(git, { recursive: true }));
        yield* io(() => writeFile(path.join(root, "tracked.txt"), "four"));
        yield* io(() =>
          writeFile(path.join(git, "objects"), "ignored-object-bytes")
        );
        yield* io(() => writeFile(outside, "ignored-target"));
        yield* io(() => symlink(outside, path.join(root, "linked-file")));
        const observedAt = 1_800_000_000_000;
        const result = yield* collectLocalStorage(
          [
            {
              id: "repo",
              kind: "worktree",
              label: "Console checkout",
              path: root,
            },
          ],
          observedAt
        );
        const worktree = result.measurements.find(
          ({ kind }) => kind === "worktree"
        );
        const filesystem = result.measurements.find(
          ({ kind }) => kind === "filesystem"
        );

        assert.equal(result.state, "available");
        assert.equal(result.physicalDevices, "unsupported");
        assert.equal(result.observedAt, observedAt);
        assert.equal(worktree?.usedBytes, 4);
        assert.equal(worktree?.samples[0]?.at, observedAt);
        assert.equal(Number.isFinite(filesystem?.capacityBytes), true);
        assert.equal(Number.isFinite(filesystem?.freeBytes), true);
        assert.equal(
          result.measurements.some(
            ({ id, label }) =>
              id.includes(temporary) || label.includes(temporary)
          ),
          false
        );
        const linkedRoot = path.join(temporary, "linked-root");
        yield* io(() => symlink(root, linkedRoot));
        const symlinked = yield* collectLocalStorage([
          {
            id: "linked",
            kind: "directory",
            label: "Linked",
            path: linkedRoot,
          },
        ]);
        assert.equal(symlinked.state, "partial");
        assert.equal(symlinked.measurements[0]?.usedBytes, null);
      })
    )
);

it.effect(
  "makes nested roots and cross-root hardlinks incomplete rather than summing",
  () =>
    withTemp((temporary) =>
      Effect.gen(function* () {
        const parent = path.join(temporary, "parent");
        const nested = path.join(parent, "nested");
        yield* io(() => mkdir(nested, { recursive: true }));
        yield* io(() => writeFile(path.join(nested, "shared"), "12345678"));
        const overlapping = yield* collectLocalStorage(
          [
            { id: "parent", kind: "directory", label: "Parent", path: parent },
            { id: "nested", kind: "worktree", label: "Nested", path: nested },
          ],
          1
        );
        assert.equal(overlapping.state, "partial");

        const other = path.join(temporary, "other");
        yield* io(() => mkdir(other));
        yield* io(() =>
          link(path.join(nested, "shared"), path.join(other, "shared-link"))
        );
        const hardlinks = yield* collectLocalStorage(
          [
            { id: "one", kind: "directory", label: "One", path: nested },
            { id: "two", kind: "worktree", label: "Two", path: other },
          ],
          2
        );
        assert.equal(hardlinks.state, "partial");
        assert.equal(
          hardlinks.measurements.filter(({ kind }) => kind === "filesystem")
            .length,
          1
        );
        assert.equal(
          hardlinks.measurements.find(({ id }) => id === "one")?.usedBytes,
          null
        );
        assert.equal(
          hardlinks.measurements.find(({ id }) => id === "two")?.usedBytes,
          null
        );
        assert.equal(
          hardlinks.measurements.some(
            ({ id, label }) =>
              id.includes(temporary) || label.includes(temporary)
          ),
          false
        );
      })
    )
);

it("calculates decreases and zero-baseline changes and bounds sample history", () => {
  assert.deepEqual(changeBetween({ at: 1, value: 10 }, { at: 2, value: 5 }), {
    bytes: -5,
    percent: -50,
  });
  assert.deepEqual(changeBetween({ at: 1, value: 0 }, { at: 2, value: 3 }), {
    bytes: 3,
    percent: null,
  });
  assert.equal(changeBetween({ at: 1, value: 10 }, null), undefined);
  let bounded: readonly { readonly at: number; readonly value: number }[] = [];
  for (let index = 0; index < 130; index += 1) {
    bounded = appendLocalStorageSample(bounded, { at: index, value: index });
  }
  assert.equal(bounded.length, 121);
  assert.equal(bounded[0]?.at, 9);
});
