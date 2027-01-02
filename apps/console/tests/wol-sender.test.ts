import { it } from "@effect/vitest";
import { DateTime, Effect, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { assert } from "vitest";

import { evaluateWakePhase } from "../server/src/wol-action.ts";
import { buildMagicPacket } from "../server/src/wol-magic-packet.ts";
import { createWolSenderHandler } from "../server/src/wol-sender.ts";

const alias = "desktop";
const mac = "02:00:00:00:00:01";
const broadcast = "192.0.2.255";
const endpoint = "https://sender.example.test/wake";
const token = "fixture-wake-token";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "bounds the LAN sender to authenticated, alias-only magic packets",
  () =>
    Effect.gen(function* () {
      const sent: { packet: Uint8Array; address: string; port: number }[] = [];
      const app = HttpRouter.toWebHandler(
        createWolSenderHandler(
          {
            readToken: Effect.succeed(token),
            targets: [{ alias, broadcast, mac }],
          },
          {
            send: (packet, address, port) =>
              Effect.sync(() => {
                sent.push({ address, packet, port });
              }),
          }
        ),
        { disableLogger: true }
      );
      yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
      const post = (body: unknown, supplied = token) =>
        Effect.promise(() =>
          app.handler(
            new Request(endpoint, {
              body: encodeJson(body),
              headers: {
                authorization: `Bearer ${supplied}`,
                "content-type": "application/json",
              },
              method: "POST",
            })
          )
        );
      assert.equal((yield* post({ alias }, "wrong")).status, 403);
      assert.equal((yield* post({ alias: "unknown" })).status, 404);
      assert.equal((yield* post({})).status, 400);
      for (const key of ["mac", "ip", "address", "broadcast", "host", "port"]) {
        assert.equal((yield* post({ alias, [key]: "rejected" })).status, 400);
      }
      assert.isEmpty(sent);
      assert.equal((yield* post({ alias })).status, 204);
      assert.equal((yield* post({ alias })).status, 429);
      assert.deepEqual(sent, [
        {
          address: broadcast,
          packet: Uint8Array.from([
            255,
            255,
            255,
            255,
            255,
            255,
            ...Array.from({ length: 16 }, () => [2, 0, 0, 0, 0, 1]).flat(),
          ]),
          port: 9,
        },
      ]);
      assert.throws(() => buildMagicPacket("02:00:00:00:00:GG"));
      assert.throws(() => buildMagicPacket("020000000001"));
    })
);

it("uses only post-request evidence and times out without guessing power state", () => {
  const requestedAt = "2026-01-01T00:00:00.000Z";
  const fresh = "2026-01-01T00:00:01.000Z";
  const sent = {
    alias,
    freshHeartbeatAt: null,
    id: "fixture",
    nodeReadyAt: null,
    note: "fixture",
    phase: "sent",
    requestedAt,
    sentAt: requestedAt,
    servicesRecoveredAt: null,
    timedOutAt: null,
  } as const;
  const time = DateTime.toEpochMillis(DateTime.makeUnsafe(fresh));
  const advance = (
    record: Parameters<typeof evaluateWakePhase>[0],
    observation: Parameters<typeof evaluateWakePhase>[1]
  ) =>
    evaluateWakePhase(record, { checkedAt: fresh, ...observation }, time, 5000);
  assert.equal(
    advance(
      { ...sent, phase: "requested", sentAt: null },
      { hostHeartbeatAt: fresh }
    ).phase,
    "requested"
  );
  const stale = advance(sent, {
    hostHeartbeatAt: requestedAt,
    nodeLeaseRenewedAt: "2025-12-31T23:59:59.000Z",
    nodeReady: true,
    servicesRecovered: true,
  });
  assert.equal(stale.phase, "sent");
  assert.include(stale.note, "does not prove the machine woke");
  const heartbeat = advance(stale, { hostHeartbeatAt: fresh });
  assert.deepInclude(heartbeat, {
    freshHeartbeatAt: fresh,
    phase: "fresh-host-heartbeat",
  });
  assert.equal(
    advance(heartbeat, { nodeLeaseRenewedAt: requestedAt, nodeReady: true })
      .phase,
    "fresh-host-heartbeat"
  );
  const ready = advance(heartbeat, {
    nodeLeaseRenewedAt: fresh,
    nodeReady: true,
  });
  assert.deepInclude(ready, { nodeReadyAt: fresh, phase: "node-ready" });
  const recovered = advance(ready, {
    nodeLeaseRenewedAt: fresh,
    nodeReady: true,
    servicesRecovered: true,
  });
  assert.deepInclude(recovered, {
    phase: "services-recovered",
    servicesRecoveredAt: fresh,
  });
  const deadline =
    DateTime.toEpochMillis(DateTime.makeUnsafe(requestedAt)) + 5000;
  const timedOut = evaluateWakePhase(ready, {}, deadline, 5000);
  assert.equal(timedOut.phase, "timed-out");
  assert.equal(timedOut.timedOutAt, "2026-01-01T00:00:05.000Z");
  assert.include(timedOut.note, "does not prove the machine is powered off");
  assert.strictEqual(
    evaluateWakePhase(recovered, {}, deadline, 5000),
    recovered
  );
  assert.strictEqual(
    evaluateWakePhase(
      timedOut,
      { nodeLeaseRenewedAt: fresh, nodeReady: true, servicesRecovered: true },
      deadline,
      5000
    ),
    timedOut
  );
});
