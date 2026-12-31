import {
  EvidenceRef,
  ItemDatePatch,
  ItemDetails,
  PersonalTrackerStore,
  PriceObservation,
} from "@homelab/personal-tracker";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";

import {
  personalItem,
  personalItemWrite,
  personalWrite,
  withPersonalStore,
} from "./owned-route.ts";

const Snooze = Schema.Struct({ until: Schema.NonEmptyString });
const ConfirmRefund = Schema.Struct({ evidenceRef: EvidenceRef });

const status = {
  DuplicateInputError: 409,
  InvalidAmountError: 400,
  InvalidBody: 400,
  InvalidDateError: 400,
  InvalidInputError: 400,
  ItemClosedError: 409,
  ItemNotFoundError: 404,
  MissingEvidenceError: 400,
  ScopeViolationError: 403,
  TrackerStorageError: 503,
  WrongItemKindError: 409,
  WrongOwnerError: 403,
} as const;

const path = "/api/personal/tracker";
type Store = Context.Service.Shape<typeof PersonalTrackerStore>;
const manual = (owner: string) => ({ owner, source: "manual" as const });

export const personalTrackerRoutes = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const owned = yield* withPersonalStore("tracker", (owner, file) =>
        Layer.build(
          file === null
            ? PersonalTrackerStore.inMemory({ owner })
            : PersonalTrackerStore.file({ owner }, file)
        ).pipe(Effect.map(Context.get(PersonalTrackerStore)))
      );
      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            path,
            owned((store, owner) => store.listItems(manual(owner)), status)
          );
          yield* router.add(
            "GET",
            `${path}/decisions`,
            owned(
              Effect.fnUntraced(function* (store, owner, request) {
                const { searchParams } = new URL(request.url, "http://console");
                const asOf =
                  searchParams.get("asOf") ??
                  new Date(yield* Clock.currentTimeMillis).toISOString();
                const timeZone = searchParams.get("timeZone") ?? "UTC";
                return yield* store.evaluateView(manual(owner), asOf, timeZone);
              }),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/items`,
            owned(
              personalWrite(ItemDetails)((store: Store, owner, input) =>
                store.addItem(manual(owner), input)
              ),
              status,
              201
            )
          );
          yield* router.add(
            "PATCH",
            `${path}/items/:id/dates`,
            owned(
              personalItemWrite(ItemDatePatch)(
                (store: Store, owner, id, input) =>
                  store.updateDates(manual(owner), id, input)
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/items/:id/observations`,
            owned(
              personalItemWrite(PriceObservation)(
                (store: Store, owner, id, input) =>
                  store.recordPriceObservation(manual(owner), id, input)
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/items/:id/snooze`,
            owned(
              personalItemWrite(Snooze)((store: Store, owner, id, input) =>
                store.snoozeItem(manual(owner), id, input.until)
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/items/:id/confirm-refund`,
            owned(
              personalItemWrite(ConfirmRefund)(
                (store: Store, owner, id, input) =>
                  store.confirmRefund(manual(owner), id, input.evidenceRef)
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/items/:id/close`,
            owned(
              personalItem((store: Store, owner, id) =>
                store.closeItem(manual(owner), id)
              ),
              status
            )
          );
        })
      );
    })
  );
