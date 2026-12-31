import { it } from "@effect/vitest";
import { TrackerItem } from "@homelab/personal-tracker";
import { Effect, Schema } from "effect";
import { expect } from "vitest";

import {
  enabled,
  expectProblem,
  json,
  read,
  sentinel,
} from "./support/personal-app.ts";
import {
  at,
  common,
  evidenceRef,
  items,
  open,
  readAfterRequest,
} from "./support/personal-tracker-app.ts";

it.effect(
  "records manual price crossings without delivery and handles snooze and close",
  () =>
    Effect.gen(function* () {
      const { request } = yield* open(enabled);
      const watched = yield* read(
        yield* request(
          items,
          json("POST", {
            ...common,
            dedupeKey: "watch",
            kind: "price_watch",
            targetPrice: { amountMinor: 100, currency: "USD" },
          })
        ),
        TrackerItem
      );
      const route = `${items}/${watched.id}`;
      const observe = (
        observationId: string,
        amountMinor: number,
        currency: string
      ) =>
        request(
          `${route}/observations`,
          json("POST", {
            evidenceRef,
            observationId,
            price: { amountMinor, currency },
          })
        );
      yield* expectProblem(
        yield* observe("invalid", -1, "USD"),
        400,
        "invalid"
      );
      expect((yield* observe("mismatch", 50, "EUR")).status).toBe(200);
      expect(yield* readAfterRequest(at(), request)).toMatchObject({
        priceWatches: [
          expect.objectContaining({ warnings: ["currency_mismatch"] }),
        ],
        proposedReminders: [],
      });
      expect((yield* observe("first", 90, "USD")).status).toBe(200);
      const crossing = yield* readAfterRequest(at(), request);
      expect(crossing).toMatchObject({
        outgoingActionsCount: 0,
        proposedReminders: [
          expect.objectContaining({
            reason: "price_crossing",
            outgoingAction: "none",
          }),
        ],
      });
      yield* expectProblem(yield* observe("first", 95, "USD"), 409, "invalid");
      expect((yield* observe("second", 80, "USD")).status).toBe(200);
      const proposals = Schema.Struct({
        proposedReminders: Schema.Array(Schema.Unknown),
      });
      const expected = yield* Schema.decodeUnknownEffect(proposals)(crossing);
      expect(yield* read(yield* request(at()), proposals)).toEqual(expected);
      expect(
        (yield* request(
          `${route}/snooze`,
          json("POST", { until: "2028-03-13T04:30:00Z" })
        )).status
      ).toBe(200);
      expect(yield* readAfterRequest(at(), request)).toMatchObject({
        proposedReminders: [],
      });
      expect(
        yield* read(yield* request(at("2028-03-13T04:30:00Z")), proposals)
      ).toEqual(expected);
      yield* expectProblem(
        yield* request(`${items}/${sentinel}/close`, { method: "POST" }),
        404,
        "invalid"
      );
      const closed = yield* read(
        yield* request(`${route}/close`, { method: "POST" }),
        TrackerItem
      );
      expect(closed.status).toBe("closed");
      expect(yield* readAfterRequest(at(), request)).toMatchObject({
        proposedReminders: [],
      });
      yield* expectProblem(yield* observe("closed", 80, "USD"), 409, "invalid");
    })
);
