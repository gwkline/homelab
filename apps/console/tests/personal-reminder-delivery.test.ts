import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, vi } from "vitest";

import {
  isDeliveryConfirmed,
  makeInMemoryOutboxStore,
  makeReminderDeliveryEngine,
} from "../server/src/personal/reminder-delivery.ts";
import type { ReminderDeliveryPolicy } from "../server/src/personal/reminder-delivery.ts";

const hour = 60 * 60 * 1000;
const event = {
  eventKey: "event-fixture",
  expiresAtMs: 32 * hour,
  opaqueRef: "ref-fixture",
};
const policy: ReminderDeliveryPolicy = {
  maxPrimaryAttempts: 2,
  optedIn: true,
  receiptTimeoutMs: 100,
};

it.effect("waits for explicit evidence and does not regress a read", () =>
  Effect.sync(() => {
    const primary = vi.fn(() => "accepted" as const);
    const engine = makeReminderDeliveryEngine({
      policy,
      primary,
      store: makeInMemoryOutboxStore(),
    });
    expect(engine.enqueue(event, 0)).toMatchObject({ state: "queued" });
    const accepted = engine.step(event.eventKey, 1);
    expect(accepted).toMatchObject({ state: "accepted" });
    expect(isDeliveryConfirmed("queued")).toBe(false);
    expect(isDeliveryConfirmed("accepted")).toBe(false);
    expect(isDeliveryConfirmed("unknown")).toBe(false);
    expect(isDeliveryConfirmed("received")).toBe(true);
    expect(isDeliveryConfirmed("read")).toBe(true);
    expect(engine.recordReceipt(event.eventKey, 2)).toMatchObject({
      receivedAtMs: 2,
      state: "received",
    });
    expect(engine.recordRead(event.eventKey, 3)).toMatchObject({
      readAtMs: 3,
      state: "read",
    });
    expect(engine.recordReceipt(event.eventKey, 4)).toMatchObject({
      readAtMs: 3,
      receivedAtMs: 2,
      state: "read",
    });
    expect(engine.step(event.eventKey, 400)).toMatchObject({ state: "read" });
    expect(engine.listInbox()).toEqual([]);
    expect(primary).toHaveBeenCalledTimes(1);
  })
);

it.effect(
  "replays snapshots across timeout and emits one opaque fallback",
  () =>
    Effect.sync(() => {
      const primary = vi.fn(() => "accepted" as const);
      const store = makeInMemoryOutboxStore();
      const engine = makeReminderDeliveryEngine({ policy, primary, store });
      const withContent = {
        ...event,
        content: "Synthetic body that must not leak",
      };
      engine.enqueue(withContent, 0);
      engine.step(event.eventKey, 1);
      const restart = (snapshot: ReturnType<typeof store.snapshot>) => {
        const reopened = makeInMemoryOutboxStore(snapshot);
        return {
          engine: makeReminderDeliveryEngine({
            policy,
            primary,
            store: reopened,
          }),
          store: reopened,
        };
      };
      const resumed = restart(store.snapshot());
      expect(
        resumed.engine.enqueue({ ...event, opaqueRef: "different-ref" }, 40)
      ).toMatchObject({
        opaqueRef: event.opaqueRef,
        queuedAtMs: 0,
        state: "accepted",
      });
      expect(resumed.engine.step(event.eventKey, 100)).toMatchObject({
        state: "accepted",
      });
      expect(resumed.engine.listInbox()).toEqual([]);
      expect(resumed.engine.step(event.eventKey, 101)).toMatchObject({
        state: "unknown",
      });
      const replayed = restart(resumed.store.snapshot()).engine;
      const queuedItem = {
        deliveredAtMs: 101,
        eventKey: event.eventKey,
        opaqueRef: event.opaqueRef,
        readAtMs: null,
        state: "queued",
      };
      expect(replayed.step(event.eventKey, 150)).toMatchObject({
        fallbackAtMs: 101,
      });
      expect(replayed.listInbox()).toEqual([queuedItem]);
      expect(replayed.recordReceipt(event.eventKey, 200)).toEqual({
        acceptedAtMs: 1,
        eventKey: event.eventKey,
        expiresAtMs: event.expiresAtMs,
        fallbackAtMs: 101,
        opaqueRef: event.opaqueRef,
        primaryAttempts: 1,
        queuedAtMs: 0,
        readAtMs: null,
        receivedAtMs: 200,
        state: "received",
      });
      expect(replayed.listInbox()).toEqual([queuedItem]);
      expect(replayed.recordRead(event.eventKey, 201)).toMatchObject({
        state: "read",
      });
      replayed.recordRead(event.eventKey, 202);
      replayed.step(event.eventKey, 203);
      expect(replayed.listInbox()).toEqual([
        { ...queuedItem, readAtMs: 201, state: "read" },
      ]);
      expect(primary.mock.calls).toEqual([
        [
          {
            attempt: 1,
            eventKey: event.eventKey,
            opaqueRef: event.opaqueRef,
          },
        ],
      ]);
      expect(resumed.store.snapshot()).not.toContain(withContent.content);
    })
);

it.effect(
  "persists retry budget before transport and defers within wrap-around quiet hours",
  () =>
    Effect.sync(() => {
      const store = makeInMemoryOutboxStore();
      let restartSnapshot = "";
      const primary = vi
        .fn(() => "unknown" as const)
        .mockImplementationOnce(() => {
          restartSnapshot = store.snapshot();
          return "unknown";
        });
      const active = {
        ...policy,
        quietHours: { endHourUtc: 7, startHourUtc: 22 },
      };
      const engine = makeReminderDeliveryEngine({
        policy: active,
        primary,
        store,
      });
      engine.enqueue(event, 21 * hour);
      engine.step(event.eventKey, 21 * hour);
      const resumed = makeReminderDeliveryEngine({
        policy: active,
        primary,
        store: makeInMemoryOutboxStore(restartSnapshot),
      });
      expect(resumed.step(event.eventKey, 22 * hour)).toMatchObject({
        primaryAttempts: 1,
      });
      expect(resumed.step(event.eventKey, 30 * hour)).toMatchObject({
        primaryAttempts: 1,
      });
      expect(resumed.listInbox()).toEqual([]);
      expect(resumed.step(event.eventKey, 31 * hour)).toMatchObject({
        fallbackAtMs: 31 * hour,
        primaryAttempts: 2,
        state: "unknown",
      });
      resumed.step(event.eventKey, 31 * hour + 1);
      expect(primary).toHaveBeenCalledTimes(2);
      expect(resumed.listInbox()).toHaveLength(1);
    })
);

it.effect(
  "defers fallback in daytime quiet hours but never dispatches expired events",
  () =>
    Effect.sync(() => {
      const primary = vi.fn(() => "accepted" as const);
      const engine = makeReminderDeliveryEngine({
        policy: { ...policy, quietHours: { endHourUtc: 14, startHourUtc: 12 } },
        primary,
        store: makeInMemoryOutboxStore(),
      });
      engine.enqueue(event, 11 * hour);
      engine.step(event.eventKey, 12 * hour - 1);
      expect(engine.step(event.eventKey, 12 * hour + 99)).toMatchObject({
        state: "unknown",
      });
      expect(engine.listInbox()).toEqual([]);
      expect(engine.step(event.eventKey, 14 * hour)).toMatchObject({
        fallbackAtMs: 14 * hour,
      });

      const expired = { ...event, eventKey: "expired", expiresAtMs: 15 * hour };
      engine.enqueue(expired, 14 * hour);
      expect(engine.step(expired.eventKey, expired.expiresAtMs)).toMatchObject({
        primaryAttempts: 0,
      });

      const expiredAfterAcceptance = {
        ...expired,
        eventKey: "expired-accepted",
      };
      engine.enqueue(expiredAfterAcceptance, 14 * hour);
      engine.step(expiredAfterAcceptance.eventKey, 14 * hour);
      expect(
        engine.step(
          expiredAfterAcceptance.eventKey,
          expiredAfterAcceptance.expiresAtMs
        )
      ).toMatchObject({ fallbackAtMs: null, state: "unknown" });
      expect(primary).toHaveBeenCalledTimes(2);
      expect(engine.listInbox()).toHaveLength(1);
    })
);

it.effect(
  "rejects blank event keys and never sends or acknowledges while opted out",
  () =>
    Effect.sync(() => {
      const primary = vi.fn(() => "accepted" as const);
      const engine = makeReminderDeliveryEngine({
        policy: { ...policy, optedIn: false },
        primary,
        store: makeInMemoryOutboxStore(),
      });
      expect(engine.listInbox()).toEqual([]);
      expect(engine.getDiagnostics(event.eventKey)).toBeNull();
      expect(engine.enqueue({ ...event, eventKey: " " }, 0)).toBeNull();
      expect(() =>
        makeInMemoryOutboxStore('[{"eventKey":"broken"}]')
      ).toThrow();
      engine.enqueue(event, 0);
      expect(engine.step(event.eventKey, 1)).toEqual({ optedOut: true });
      expect(engine.recordReceipt(event.eventKey, 2)).toBeNull();
      expect(engine.recordRead(event.eventKey, 2)).toBeNull();
      expect(engine.getDiagnostics(event.eventKey)).toMatchObject({
        state: "queued",
      });
      expect(engine.listInbox()).toEqual([]);
      expect(primary).not.toHaveBeenCalled();
    })
);
