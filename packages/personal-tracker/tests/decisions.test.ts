import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { common, evidence, manual, now, withStore } from "./fixture.ts";

it.effect(
  "distinguishes a renewal notice from renewal and flags missing or conflicting dates",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        const valid = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "valid",
          kind: "renewal",
          noticeDate: "2028-03-15",
          renewalDate: "2028-04-14",
        });
        const conflict = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "conflict",
          kind: "renewal",
          noticeDate: "2028-03-16",
          renewalDate: "2028-03-14",
        });
        const missing = yield* store.addItem(manual, {
          ...common,
          evidenceRefs: [],
          dedupeKey: "unknown",
          kind: "renewal",
        });
        const view = yield* store.evaluateView(manual, now, "America/New_York");
        expect(view.renewals).toEqual([
          expect.objectContaining({
            itemId: valid.id,
            noticeDate: "2028-03-15",
            renewalDate: "2028-04-14",
            effectiveDate: "2028-03-15",
            daysRemaining: 0,
          }),
          expect.objectContaining({
            itemId: conflict.id,
            urgency: "unknown",
            warnings: ["notice_after_renewal"],
          }),
          expect.objectContaining({
            itemId: missing.id,
            urgency: "unknown",
            warnings: [
              "missing_notice_date",
              "missing_renewal_date",
              "missing_evidence",
            ],
          }),
        ]);
        expect(view.proposedReminders).toEqual([
          expect.objectContaining({
            itemId: valid.id,
            reason: "renewal_notice",
            outgoingAction: "none",
          }),
        ]);
        const onRenewal = yield* store.evaluateView(
          manual,
          "2028-04-14T13:00:00Z",
          "America/New_York"
        );
        expect(onRenewal.renewals[0]).toMatchObject({
          effectiveDate: "2028-04-14",
          urgency: "due",
        });
        expect(onRenewal.proposedReminders).toEqual([
          expect.objectContaining({ itemId: valid.id, reason: "renewal_due" }),
        ]);
      })
    )
);

it.effect("proposes notice on the day it shares with renewal", () =>
  withStore((store) =>
    Effect.gen(function* () {
      const item = yield* store.addItem(manual, {
        ...common,
        dedupeKey: "same-day",
        kind: "renewal",
        noticeDate: "2028-03-15",
        renewalDate: "2028-03-15",
      });
      const onDate = yield* store.evaluateView(manual, now, "America/New_York");
      expect(onDate.renewals[0]).toMatchObject({
        noticeDate: "2028-03-15",
        renewalDate: "2028-03-15",
        urgency: "due",
      });
      expect(onDate.proposedReminders).toEqual([
        expect.objectContaining({ itemId: item.id, reason: "renewal_notice" }),
      ]);
      const afterDate = yield* store.evaluateView(
        manual,
        "2028-03-16T16:00:00Z",
        "America/New_York"
      );
      expect(afterDate.proposedReminders).toEqual([
        expect.objectContaining({ itemId: item.id, reason: "renewal_due" }),
      ]);
    })
  )
);

it.effect(
  "separates returns, outstanding refunds and warranties without verifying an overdue refund",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        const returns = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "return",
          kind: "return_cutoff",
          returnCutoffDate: "2028-03-15",
        });
        const refund = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "refund",
          kind: "refund",
          expectedByDate: "2028-03-14",
        });
        const warranty = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "warranty",
          kind: "warranty",
          expiryDate: "2028-03-20",
        });
        const view = yield* store.evaluateView(manual, now, "UTC");
        expect(view.returnCutoffs).toEqual([
          expect.objectContaining({ itemId: returns.id, urgency: "due" }),
        ]);
        expect(view.outstandingRefunds).toEqual([
          expect.objectContaining({
            itemId: refund.id,
            refundVerification: "unverified",
            urgency: "overdue",
            warnings: ["unverified_overdue"],
          }),
        ]);
        expect(view.warranties).toEqual([
          expect.objectContaining({
            itemId: warranty.id,
            urgency: "upcoming",
            daysRemaining: 5,
          }),
        ]);
        for (const card of [
          ...view.returnCutoffs,
          ...view.outstandingRefunds,
          ...view.warranties,
        ]) {
          expect(card.evidenceRefs).toEqual([evidence]);
          expect(card.manualNextStep).not.toBe("");
        }
        expect(view.outgoingActionsCount).toBe(0);
        expect(view.proposedReminders).toEqual([
          expect.objectContaining({
            itemId: returns.id,
            reason: "return_due",
            outgoingAction: "none",
          }),
          expect.objectContaining({
            itemId: refund.id,
            reason: "refund_follow_up",
            outgoingAction: "none",
          }),
        ]);

        const noEvidence = yield* Effect.flip(
          store.confirmRefund(manual, refund.id)
        );
        expect(noEvidence._tag).toBe("MissingEvidenceError");
        const invalidEvidence = yield* Effect.flip(
          store.confirmRefund(manual, refund.id, { ...evidence, id: " " })
        );
        expect(invalidEvidence._tag).toBe("MissingEvidenceError");
        const wrongOwner = yield* Effect.flip(
          store.confirmRefund(
            { ...manual, owner: "other" },
            refund.id,
            evidence
          )
        );
        expect(wrongOwner._tag).toBe("WrongOwnerError");
        const confirmed = yield* store.confirmRefund(
          manual,
          refund.id,
          evidence
        );
        expect(confirmed.refundConfirmation).toEqual(evidence);
        const updatedView = yield* store.evaluateView(manual, now, "UTC");
        expect(updatedView.outstandingRefunds).toEqual([]);
        expect(
          updatedView.proposedReminders.map((reminder) => reminder.reason)
        ).toEqual(["return_due"]);
      })
    )
);

it.effect(
  "suppresses snoozed reminders, restores them on expiry, and rejects closed mutations",
  () =>
    withStore((store) =>
      Effect.gen(function* () {
        const item = yield* store.addItem(manual, {
          ...common,
          dedupeKey: "due",
          kind: "warranty",
          expiryDate: "2028-03-14",
        });
        const before = yield* store.evaluateView(manual, now, "UTC");
        yield* store.snoozeItem(manual, item.id, "2028-03-15T18:00:00+01:00");
        const snoozed = yield* store.evaluateView(
          manual,
          "2028-03-15T16:59:59Z",
          "UTC"
        );
        expect(snoozed.warranties[0]?.status).toBe("snoozed");
        expect(snoozed.proposedReminders).toEqual([]);
        const resurfaced = yield* store.evaluateView(
          manual,
          "2028-03-15T17:00:00Z",
          "UTC"
        );
        expect(resurfaced.warranties[0]?.status).toBe("open");
        expect(
          resurfaced.proposedReminders.map(({ eventKey }) => eventKey)
        ).toEqual(before.proposedReminders.map(({ eventKey }) => eventKey));
        yield* store.closeItem(manual, item.id);
        const error = yield* Effect.flip(
          store.snoozeItem(manual, item.id, now)
        );
        expect(error._tag).toBe("ItemClosedError");
        const after = yield* store.evaluateView(manual, now, "UTC");
        expect(after.warranties[0]).toMatchObject({
          status: "closed",
          urgency: "inactive",
        });
        expect(after.proposedReminders).toEqual([]);
      })
    )
);
