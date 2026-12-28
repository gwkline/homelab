import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { common, evidence, manual, now, withStore } from "./fixture.ts";

it.effect(
  "uses one opaque proposal per crossing and never compares a mismatched currency",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        const item = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "watch",
          kind: "price_watch",
          targetPrice: { amountMinor: 1000, currency: "USD" },
        });
        const observe = (
          observationId: string,
          amountMinor: number,
          currency = "USD"
        ) =>
          store.recordPriceObservation(manual, item.id, {
            observationId,
            price: { amountMinor, currency },
            evidenceRef: { ...evidence, id: observationId },
          });
        const view = () => store.evaluateView(manual, now, "UTC");
        const empty = yield* view();
        expect(empty.priceWatches[0]?.urgency).toBe("unknown");
        expect(empty.proposedReminders).toEqual([]);
        yield* observe("above", 1100);
        expect((yield* view()).proposedReminders).toEqual([]);
        yield* observe("first-private-input", 1000);
        const crossed = yield* view();
        expect(crossed.priceWatches[0]).toMatchObject({
          urgency: "target_reached",
          evidenceRefs: [
            evidence,
            { ...evidence, id: "above" },
            { ...evidence, id: "first-private-input" },
          ],
          manualNextStep: expect.any(String),
        });
        expect(crossed.proposedReminders).toEqual([
          expect.objectContaining({
            kind: "price_watch",
            reason: "price_crossing",
            opaqueRef: item.id,
            outgoingAction: "none",
          }),
        ]);
        expect(crossed.proposedReminders[0]?.eventKey).not.toContain(
          "first-private-input"
        );
        yield* observe("still-below", 900);
        yield* observe("still-below", 900);
        expect(
          (yield* store.getItem(manual, item.id)).priceObservations
        ).toHaveLength(3);
        expect((yield* view()).proposedReminders).toEqual(
          crossed.proposedReminders
        );
        expect((yield* Effect.flip(observe("still-below", 899)))._tag).toBe(
          "DuplicateInputError"
        );

        yield* observe("wrong-currency", 100, "EUR");
        const mismatch = yield* view();
        expect(mismatch.priceWatches[0]).toMatchObject({
          urgency: "unknown",
          warnings: ["currency_mismatch"],
        });
        expect(mismatch.proposedReminders).toEqual([]);
        yield* observe("same-crossing", 999);
        expect((yield* view()).proposedReminders).toEqual(
          crossed.proposedReminders
        );
        yield* observe("reset", 1100);
        yield* observe("recrossed", 800);
        expect((yield* view()).proposedReminders[0]?.eventKey).not.toBe(
          crossed.proposedReminders[0]?.eventKey
        );
      })
    )
);

it.effect(
  "does not accept fractional or unsafe money or a malformed currency",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        for (const targetPrice of [
          { amountMinor: 1.5, currency: "USD" },
          { amountMinor: Number.MAX_SAFE_INTEGER + 1, currency: "USD" },
          { amountMinor: 10, currency: "usd" },
        ]) {
          const error = yield* Effect.flip(
            store.addItem(manual, {
              ...common,
              kind: "price_watch",
              dedupeKey: "invalid",
              targetPrice,
            })
          );
          expect(error._tag).toBe("InvalidAmountError");
        }
        expect(
          (yield* store.evaluateView(manual, now, "UTC")).priceWatches
        ).toEqual([]);
      })
    )
);
