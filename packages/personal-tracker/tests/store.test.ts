import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import pathUtils from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { PersonalTrackerStore, assertPersonalScope } from "../src/index.ts";
import type { PersonalScope } from "../src/index.ts";
import { common, evidence, manual, now, owner, withStore } from "./fixture.ts";

const withDirectory = <A, E, R>(run: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      mkdtemp(pathUtils.join(tmpdir(), "personal-tracker-test-"))
    ),
    run,
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true }))
  );

const fileStore =
  (path: string, trackerOwner = owner) =>
  <A, E, R>(
    run: (store: PersonalTrackerStore["Service"]) => Effect.Effect<A, E, R>
  ) =>
    PersonalTrackerStore.pipe(
      Effect.flatMap(run),
      Effect.provide(
        PersonalTrackerStore.file(
          { owner: trackerOwner, approvedSourceIds: ["fixture-isolated"] },
          path
        )
      )
    );

const input = {
  ...common,
  kind: "return_cutoff",
  dedupeKey: "fixture-return",
  returnCutoffDate: "2028-03-14",
} as const;

it.effect(
  "persists corrected dates on the same item and preserves owner and close guards",
  () =>
    withDirectory((dir) =>
      Effect.gen(function* () {
        const path = pathUtils.join(dir, "date-correction.json");
        const run = fileStore(path);
        const patch = { kind: "renewal", noticeDate: "2028-03-15" } as const;
        const first = yield* run((store) =>
          Effect.gen(function* () {
            const item = yield* store.addItem(manual, {
              ...common,
              dedupeKey: "fixture-renewal",
              kind: "renewal",
              renewalDate: "2028-04-01",
            });
            expect(
              (yield* Effect.flip(
                store.updateDates({ ...manual, owner: "other" }, item.id, patch)
              ))._tag
            ).toBe("WrongOwnerError");
            expect(
              (yield* Effect.flip(
                store.updateDates(manual, item.id, {
                  ...patch,
                  noticeDate: "2028-02-30",
                })
              ))._tag
            ).toBe("InvalidDateError");
            expect(
              (yield* Effect.flip(
                store.updateDates(manual, item.id, {
                  kind: "warranty",
                  expiryDate: "2028-03-15",
                })
              ))._tag
            ).toBe("WrongItemKindError");
            expect(yield* store.getItem(manual, item.id)).toEqual(item);
            expect(
              yield* store.updateDates(manual, item.id, { kind: "renewal" })
            ).toEqual(item);
            const updated = yield* store.updateDates(manual, item.id, patch);
            expect(updated).toMatchObject({
              details: {
                ...patch,
                dedupeKey: "fixture-renewal",
                renewalDate: "2028-04-01",
              },
              id: item.id,
              revision: item.revision + 1,
            });
            return updated;
          })
        );
        yield* run((store) =>
          Effect.gen(function* () {
            expect(yield* store.getItem(manual, first.id)).toEqual(first);
            const view = yield* store.evaluateView(manual, now, "UTC");
            expect(view.proposedReminders).toEqual([
              expect.objectContaining({
                itemId: first.id,
                reason: "renewal_notice",
              }),
            ]);
            yield* store.closeItem(manual, first.id);
            expect(
              (yield* Effect.flip(store.updateDates(manual, first.id, patch)))
                ._tag
            ).toBe("ItemClosedError");
          })
        );
      })
    )
);

it.effect(
  "has an empty no-action view and rejects invalid or duplicate inputs",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        expect(yield* store.evaluateView(manual, now, "UTC")).toEqual({
          renewals: [],
          priceWatches: [],
          returnCutoffs: [],
          outstandingRefunds: [],
          warranties: [],
          proposedReminders: [],
          outgoingActionsCount: 0,
        });
        expect(
          (yield* Effect.flip(store.getItem(manual, "unknown")))._tag
        ).toBe("ItemNotFoundError");
        expect(
          (yield* Effect.flip(
            store.addItem(manual, { ...input, returnCutoffDate: "2028-02-30" })
          ))._tag
        ).toBe("InvalidDateError");
        const valid = yield* store.addItem(manual, input);
        expect((yield* Effect.flip(store.addItem(manual, input)))._tag).toBe(
          "DuplicateInputError"
        );
        expect(
          (yield* Effect.flip(store.confirmRefund(manual, valid.id, evidence)))
            ._tag
        ).toBe("WrongItemKindError");
      })
    )
);

it.effect(
  "rejects unknown provenance and wrong owners before file access",
  () =>
    withDirectory((dir) =>
      Effect.gen(function* () {
        const path = pathUtils.join(dir, "tracker.json");
        const run = fileStore(path);
        const denied: PersonalScope = {
          owner,
          source: "approved_personal",
          sourceId: "fixture-unapproved",
        };
        yield* run((store) =>
          Effect.gen(function* () {
            expect(
              (yield* Effect.flip(store.addItem(denied, input)))._tag
            ).toBe("ScopeViolationError");
            const wrongOwner = { ...manual, owner: "fixture-other" };
            expect(
              (yield* Effect.flip(store.addItem(wrongOwner, input)))._tag
            ).toBe("WrongOwnerError");
          })
        );
        expect(yield* Effect.promise(() => readdir(dir))).toEqual([]);

        yield* Effect.promise(() => writeFile(path, "invalid snapshot"));
        yield* run((store) =>
          Effect.gen(function* () {
            expect(
              (yield* Effect.flip(store.getItem(denied, "unknown")))._tag
            ).toBe("ScopeViolationError");
            expect(
              (yield* Effect.flip(
                store.getItem({ ...manual, owner: "fixture-other" }, "unknown")
              ))._tag
            ).toBe("WrongOwnerError");
            expect(
              (yield* Effect.flip(store.getItem(manual, "unknown")))._tag
            ).toBe("TrackerStorageError");
            expect(
              (yield* Effect.flip(store.addItem(manual, input)))._tag
            ).toBe("TrackerStorageError");
          })
        );
        expect((yield* Effect.flip(assertPersonalScope(owner)))._tag).toBe(
          "ScopeViolationError"
        );
        expect(
          (yield* Effect.flip(
            assertPersonalScope(owner, { ...manual, owner: " " })
          ))._tag
        ).toBe("ScopeViolationError");
        expect(
          (yield* Effect.flip(
            assertPersonalScope(owner, { ...manual, sourceId: "ambiguous" })
          ))._tag
        ).toBe("ScopeViolationError");
        expect(
          (yield* Effect.flip(
            assertPersonalScope(owner, {
              ...manual,
              source: "approved_personal",
            })
          ))._tag
        ).toBe("ScopeViolationError");
      })
    )
);

it.effect(
  "reopens an atomic snapshot with a stable reminder and refuses another owner",
  () =>
    withDirectory((dir) =>
      Effect.gen(function* () {
        const path = pathUtils.join(dir, "tracker.json");
        const run = fileStore(path);
        const approved: PersonalScope = {
          owner,
          source: "approved_personal",
          sourceId: "fixture-isolated",
        };
        const saved = yield* run((store) =>
          Effect.gen(function* () {
            const [first, second] = yield* Effect.all(
              [
                store.addItem(approved, input),
                store.addItem(manual, {
                  ...input,
                  dedupeKey: "next",
                  returnCutoffDate: "2028-03-20",
                }),
              ],
              { concurrency: 2 }
            );
            const view = yield* store.evaluateView(manual, now, "UTC");
            return { first, second, proposedReminders: view.proposedReminders };
          })
        );
        expect(yield* Effect.promise(() => readdir(dir))).toEqual([
          "tracker.json",
        ]);
        const mode = yield* Effect.promise(() =>
          stat(path).then((entry) => entry.mode.toString(8).slice(-3))
        );
        expect(mode).toBe("600");
        yield* run((store) =>
          Effect.gen(function* () {
            expect(yield* store.getItem(manual, saved.first.id)).toEqual(
              saved.first
            );
            expect(yield* store.getItem(manual, saved.second.id)).toEqual(
              saved.second
            );
            const view = yield* store.evaluateView(approved, now, "UTC");
            expect(view.proposedReminders).toEqual(saved.proposedReminders);
          })
        );
        const differentOwner = "fixture-other";
        const error = yield* fileStore(
          path,
          differentOwner
        )((store) =>
          Effect.flip(
            store.getItem({ ...manual, owner: differentOwner }, saved.first.id)
          )
        );
        expect(error._tag).toBe("WrongOwnerError");
      })
    )
);
