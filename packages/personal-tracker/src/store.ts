import { randomUUID } from "node:crypto";

import { Context, Effect, Layer, Schema, Semaphore } from "effect";

import { Instant, instantToCalendarDate } from "./calendar.ts";
import {
  DuplicateInputError,
  InvalidDateError,
  ItemClosedError,
  ItemNotFoundError,
  MissingEvidenceError,
  WrongItemKindError,
  WrongOwnerError,
} from "./errors.ts";
import { evaluate } from "./evaluator.ts";
import { filePersistence, inMemory } from "./persistence.ts";
import type { Persistence } from "./persistence.ts";
import { assertPersonalScope } from "./scope.ts";
import type { PersonalScope } from "./scope.ts";
import { EvidenceRef } from "./types.ts";
import type {
  AddItem,
  ItemDatePatch,
  PriceObservation,
  TrackerItem,
} from "./types.ts";
import {
  sameObservation,
  updateDates,
  validateItem,
  validateObservation,
} from "./validation.ts";

const findItem = (items: readonly TrackerItem[], id: string) => {
  const item = items.find((candidate) => candidate.id === id);
  return item === undefined
    ? Effect.fail(new ItemNotFoundError())
    : Effect.succeed(item);
};

type ItemUpdate<E> = (item: TrackerItem) => Effect.Effect<TrackerItem, E>;

export interface TrackerStoreOptions {
  readonly owner: string;
  readonly approvedSourceIds?: readonly string[];
}

const makeStore = Effect.fnUntraced(function* (
  options: TrackerStoreOptions,
  persistence: Persistence
) {
  const lock = yield* Semaphore.make(1);
  const { owner } = options;
  const approvedSourceIds = new Set(options.approvedSourceIds);
  const withSnapshot = <A, E>(
    scope: PersonalScope,
    use: (snapshot: Effect.Success<Persistence["load"]>) => Effect.Effect<A, E>
  ) =>
    assertPersonalScope(owner, scope, approvedSourceIds).pipe(
      Effect.andThen(
        lock.withPermit(
          Effect.gen(function* () {
            const snapshot = yield* persistence.load;
            if (snapshot.owner !== owner) {
              return yield* new WrongOwnerError();
            }
            return yield* use(snapshot);
          })
        )
      )
    );

  const updateItem = <E>(
    scope: PersonalScope,
    id: string,
    update: ItemUpdate<E>
  ) =>
    withSnapshot(
      scope,
      Effect.fnUntraced(function* (snapshot) {
        const item = yield* findItem(snapshot.items, id);
        if (item.status === "closed") {
          return yield* new ItemClosedError();
        }
        const next = yield* update(item);
        if (next === item) {
          return item;
        }
        const updated = { ...next, revision: item.revision + 1 };
        yield* persistence.save({
          ...snapshot,
          items: snapshot.items.map((candidate) =>
            candidate === item ? updated : candidate
          ),
        });
        return updated;
      })
    );

  return {
    addItem: (scope: PersonalScope, input: AddItem) =>
      withSnapshot(
        scope,
        Effect.fnUntraced(function* (snapshot) {
          const details = yield* validateItem(input);
          if (
            snapshot.items.some(
              (item) => item.details.dedupeKey === details.dedupeKey
            )
          ) {
            return yield* new DuplicateInputError();
          }
          const item: TrackerItem = {
            details,
            id: randomUUID(),
            priceObservations: [],
            revision: 0,
            status: "open",
          };
          yield* persistence.save({
            ...snapshot,
            items: [...snapshot.items, item],
          });
          return item;
        })
      ),
    closeItem: (scope: PersonalScope, id: string) =>
      updateItem(scope, id, (item) =>
        Effect.succeed({ ...item, status: "closed" })
      ),
    confirmRefund: (scope: PersonalScope, id: string, input?: EvidenceRef) =>
      updateItem(
        scope,
        id,
        Effect.fnUntraced(function* (item) {
          if (item.details.kind !== "refund") {
            return yield* new WrongItemKindError();
          }
          const refundConfirmation = yield* Schema.decodeUnknownEffect(
            EvidenceRef
          )(input).pipe(Effect.mapError(() => new MissingEvidenceError()));
          return { ...item, refundConfirmation };
        })
      ),
    evaluateView: (scope: PersonalScope, now: string, timeZone: string) =>
      withSnapshot(scope, ({ items }) =>
        instantToCalendarDate(now, timeZone).pipe(
          Effect.map((today) => evaluate(items, today, now))
        )
      ),
    getItem: (scope: PersonalScope, id: string) =>
      withSnapshot(scope, ({ items }) => findItem(items, id)),
    listItems: (scope: PersonalScope) =>
      withSnapshot(scope, ({ items }) => Effect.succeed(items)),
    recordPriceObservation: (
      scope: PersonalScope,
      id: string,
      input: PriceObservation
    ) =>
      updateItem(
        scope,
        id,
        Effect.fnUntraced(function* (item) {
          if (item.details.kind !== "price_watch") {
            return yield* new WrongItemKindError();
          }
          const observation = yield* validateObservation(input);
          const prior = item.priceObservations.find(
            (candidate) => candidate.observationId === observation.observationId
          );
          if (prior !== undefined) {
            return sameObservation(prior, observation)
              ? item
              : yield* new DuplicateInputError();
          }
          return {
            ...item,
            priceObservations: [...item.priceObservations, observation],
          };
        })
      ),
    snoozeItem: (scope: PersonalScope, id: string, until: string) =>
      updateItem(scope, id, (item) =>
        Schema.decodeEffect(Instant)(until).pipe(
          Effect.mapError(() => new InvalidDateError()),
          Effect.map((snoozedUntil) => ({
            ...item,
            snoozedUntil,
            status: "snoozed",
          }))
        )
      ),
    updateDates: (scope: PersonalScope, id: string, patch: ItemDatePatch) =>
      updateItem(scope, id, (item) =>
        updateDates(item.details, patch).pipe(
          Effect.map((details) =>
            details === item.details ? item : { ...item, details }
          )
        )
      ),
  };
});

type TrackerStoreService = Effect.Success<ReturnType<typeof makeStore>>;

export class PersonalTrackerStore extends Context.Service<
  PersonalTrackerStore,
  TrackerStoreService
>()("homelab/personal-tracker/PersonalTrackerStore") {
  static inMemory(options: TrackerStoreOptions) {
    return Layer.effect(
      PersonalTrackerStore,
      inMemory(options.owner).pipe(
        Effect.flatMap((persistence) => makeStore(options, persistence))
      )
    );
  }

  static file(options: TrackerStoreOptions, path: string) {
    return Layer.effect(
      PersonalTrackerStore,
      makeStore(options, filePersistence(options.owner, path))
    );
  }
}
