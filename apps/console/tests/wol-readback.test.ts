import { it } from "@effect/vitest";
import { ActionActor } from "@homelab/api/actions";
import {
  Clock,
  ConfigProvider,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Schema,
  Tracer,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, expect } from "vitest";

import { listActionAudit } from "../server/src/action-audit.ts";
import { wolActions } from "../server/src/wol-action.ts";
import { UniqueActionActor } from "../server/src/wol-owner.ts";
import { auditTransport } from "./support/wol-audit.ts";

const target = { alias: "desktop" };
const request = { ...target, confirmation: target.alias };
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));
const env = ConfigProvider.layer(
  ConfigProvider.fromEnvRecord({
    CONSOLE_WOL_ALLOWED_ALIASES: target.alias,
    CONSOLE_WOL_ENABLED: "true",
    CONSOLE_WOL_EVIDENCE_DIR: "/fixture/evidence",
    CONSOLE_WOL_OWNER: "owner",
    CONSOLE_WOL_SENDER_TOKEN_FILE: "/fixture/token",
    CONSOLE_WOL_SENDER_URL: "https://sender.example.test:8443/wake",
  })
);

it.effect(
  "reads actual wake phases from post-request evidence and times out without it",
  () =>
    Effect.gen(function* () {
      let evidence = "";
      const fs = FileSystem.layerNoop({
        readFileString: (path) =>
          Effect.sync(() =>
            path.endsWith(".json") ? evidence : "fixture-token"
          ),
      });
      const client = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(req, new Response(null, { status: 204 }))
        )
      );
      const actions = yield* wolActions(
        new Set(["owner"]),
        auditTransport([])
      ).pipe(
        Effect.provide(
          Layer.mergeAll(env, fs, Layer.succeed(HttpClient.HttpClient, client))
        )
      );
      const status = yield* actions.WakeMachine(request);
      assert.equal(status.phase, "sent");
      yield* TestClock.adjust("2 seconds");
      const now = iso(yield* Clock.currentTimeMillis);
      yield* TestClock.adjust("5 seconds");
      const later = iso(yield* Clock.currentTimeMillis);
      const stale = {
        ...target,
        checkedAt: now,
        hostHeartbeatAt: status.requestedAt,
        nodeLeaseRenewedAt: status.requestedAt,
        nodeReady: true,
        servicesRecovered: false,
      };
      evidence = encodeJson(stale);
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        freshHeartbeatAt: null,
        nodeReadyAt: null,
        phase: "sent",
      });
      for (const contradictory of [
        { hostHeartbeatAt: later, nodeLeaseRenewedAt: now },
        { hostHeartbeatAt: now, nodeLeaseRenewedAt: later },
      ]) {
        evidence = encodeJson({
          ...stale,
          ...contradictory,
          servicesRecovered: true,
        });
        expect.soft(yield* actions.GetWakeStatus(target)).toMatchObject({
          freshHeartbeatAt: null,
          nodeReadyAt: null,
          phase: "sent",
        });
      }
      const heartbeat = { ...stale, hostHeartbeatAt: now };
      evidence = encodeJson(heartbeat);
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        freshHeartbeatAt: now,
        nodeReadyAt: null,
        phase: "fresh-host-heartbeat",
      });
      const ready = { ...heartbeat, nodeLeaseRenewedAt: now };
      evidence = encodeJson(ready);
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        nodeReadyAt: later,
        phase: "node-ready",
      });
      evidence = encodeJson({ ...ready, servicesRecovered: true });
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        phase: "services-recovered",
        servicesRecoveredAt: later,
      });

      yield* TestClock.adjust("60 seconds");
      const second = yield* actions.WakeMachine(request);
      yield* TestClock.adjust("10 minutes");
      const timedOut = yield* actions.GetWakeStatus(target);
      assert.deepInclude(timedOut, { id: second.id, phase: "timed-out" });
      assert.include(
        timedOut?.note,
        "does not prove the machine is powered off"
      );
    }).pipe(
      Effect.provideService(ActionActor, "owner"),
      Effect.provideService(UniqueActionActor, true)
    )
);

it.effect(
  "requires a 204 acknowledgement and does not trace the private sender",
  () =>
    Effect.gen(function* () {
      const spans: Tracer.NativeSpan[] = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const client = HttpClient.make((req) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(req, new Response(null, { status: 202 }))
        )
      );
      const fs = FileSystem.layerNoop({
        readFileString: () => Effect.succeed("fixture-token"),
      });
      const send = auditTransport([]);
      const actions = yield* wolActions(new Set(["owner"]), send).pipe(
        Effect.provide(
          Layer.mergeAll(env, fs, Layer.succeed(HttpClient.HttpClient, client))
        )
      );
      const outcome = yield* actions
        .WakeMachine(request)
        .pipe(
          Effect.result,
          Effect.withSpan("wake-regression"),
          Effect.provideService(Tracer.Tracer, tracer)
        );
      expect
        .soft(
          spans.map(({ name, kind, attributes }) => ({
            name,
            kind,
            url: attributes.get("url.full"),
            host: attributes.get("server.address"),
            port: attributes.get("server.port"),
          }))
        )
        .toEqual([{ name: "wake-regression", kind: "internal" }]);
      expect.soft(outcome._tag).toBe("Failure");
      expect.soft(yield* actions.GetWakeStatus(target)).toMatchObject({
        phase: "requested",
        sentAt: null,
      });
      expect
        .soft(
          (yield* listActionAudit(send)).map(({ phase }) => phase).toSorted()
        )
        .toEqual(["requested", "unknown"]);
    }).pipe(
      Effect.provideService(ActionActor, "owner"),
      Effect.provideService(UniqueActionActor, true)
    )
);

it.effect(
  "times out a slow sender, audits a 5xx, and confirms only the retry that succeeds",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<null>();
      let calls = 0;
      const client = HttpClient.make((req) =>
        Effect.gen(function* () {
          calls += 1;
          if (calls === 1) {
            yield* Deferred.succeed(entered, null);
            return yield* Effect.never;
          }
          return HttpClientResponse.fromWeb(
            req,
            new Response(null, { status: calls === 2 ? 503 : 204 })
          );
        })
      );
      const fs = FileSystem.layerNoop({
        readFileString: () => Effect.succeed("fixture-token"),
      });
      const send = auditTransport([]);
      const actions = yield* wolActions(new Set(["owner"]), send).pipe(
        Effect.provide(
          Layer.mergeAll(env, fs, Layer.succeed(HttpClient.HttpClient, client))
        )
      );
      const slow = yield* Effect.forkChild(
        Effect.flip(actions.WakeMachine(request))
      );
      yield* Deferred.await(entered);
      yield* TestClock.adjust("4 seconds");
      assert.deepInclude(yield* Fiber.join(slow), { code: "unavailable" });
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        phase: "requested",
        sentAt: null,
      });
      assert.deepInclude(yield* Effect.flip(actions.WakeMachine(request)), {
        code: "conflict",
      });
      yield* TestClock.adjust("60 seconds");
      assert.deepInclude(yield* Effect.flip(actions.WakeMachine(request)), {
        code: "unavailable",
      });
      assert.deepInclude(yield* actions.GetWakeStatus(target), {
        phase: "requested",
        sentAt: null,
      });
      yield* TestClock.adjust("60 seconds");
      const sent = yield* actions.WakeMachine(request);
      assert.equal(sent.phase, "sent");
      assert.isString(sent.sentAt);
      assert.deepEqual(yield* actions.GetWakeStatus(target), sent);
      const audit = yield* listActionAudit(send);
      assert.sameMembers(
        audit.map(({ phase }) => phase),
        [
          "requested",
          "requested",
          "requested",
          "unknown",
          "failed",
          "succeeded",
        ]
      );
      assert.sameMembers(
        audit.filter(({ id }) => id === sent.id).map(({ phase }) => phase),
        ["requested", "succeeded"]
      );
      assert.equal(calls, 3);
    }).pipe(
      Effect.provideService(ActionActor, "owner"),
      Effect.provideService(UniqueActionActor, true)
    )
);
