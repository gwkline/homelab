import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { expect } from "vitest";

import {
  makeInMemoryOutboxStore,
  makeReminderDeliveryEngine,
} from "../server/src/personal/reminder-delivery.ts";
import { makePersonalReminderInboxRoutes } from "../server/src/personal/reminder-inbox-route.ts";

const inbox = "/api/personal-reminders/inbox";
const fixture = {
  eventKey: "fixture-event",
  opaqueRef: "fixture-ref",
  expiresAtMs: 100,
};
const owner = "owner@example.invalid";
const contentSecurityPolicy =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const setup = Effect.fnUntraced(function* (
  config: Readonly<Record<string, string>> = {},
  optedIn = true
) {
  const authDir = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "console-reminder-"))),
    (dir) => Effect.sync(() => rmSync(dir, { force: true, recursive: true }))
  );
  writeFileSync(
    path.join(authDir, "users"),
    `owner=${owner}\nother=other@example.invalid\n`
  );
  const engine = makeReminderDeliveryEngine({
    policy: { maxPrimaryAttempts: 0, optedIn, receiptTimeoutMs: 0 },
    primary: () => "unknown",
    store: makeInMemoryOutboxStore(),
  });
  engine.enqueue(fixture, 0);
  engine.step(fixture.eventKey, 1);
  const env = ConfigProvider.fromEnvRecord({
    CONSOLE_AUTH_DIR: authDir,
    CONSOLE_PERSONAL_OWNER: "owner",
    CONSOLE_TRUST_TAILNET_LOGIN: "true",
    ...config,
  });
  const app = HttpRouter.toWebHandler(
    makePersonalReminderInboxRoutes(engine).pipe(
      HttpRouter.provideRequest(NodeFileSystem.layer),
      Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
    ),
    { disableLogger: true }
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
  const request = (
    route: string,
    method = "GET",
    login: string | null = owner,
    site = "same-origin"
  ) =>
    Effect.promise(() => {
      const headers = new Headers({ "sec-fetch-site": site });
      if (login !== null) {
        headers.set("tailscale-user-login", login);
      }
      return app.handler(
        new Request(`https://console.example.invalid${route}`, {
          headers,
          method,
        })
      );
    });
  return { engine, request };
});

const expectPrivate = (response: Response, status: number) => {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store, private");
  expect(response.headers.get("content-security-policy")).toBe(
    contentSecurityPolicy
  );
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
};
const body = (response: Response) => Effect.promise(() => response.json());
const enabled = { CONSOLE_PERSONAL_REMINDERS_ENABLED: "true" };

it.effect(
  "lets only the owner list and explicitly acknowledge an opaque fallback",
  () =>
    Effect.gen(function* () {
      const { engine, request } = yield* setup(enabled);
      const itemPath = `${inbox}/${fixture.eventKey}`;
      const initial = yield* request(inbox);
      expectPrivate(initial, 200);
      const expectedItem = {
        deliveredAtMs: 1,
        eventKey: fixture.eventKey,
        opaqueRef: fixture.opaqueRef,
        readAtMs: null,
        state: "queued",
      };
      expect(yield* body(initial)).toEqual({
        items: [expectedItem],
        optedOut: false,
      });
      expect(engine.getDiagnostics(fixture.eventKey)).toMatchObject({
        state: "unknown",
      });
      const received = yield* request(`${itemPath}/receipt`, "POST");
      expectPrivate(received, 200);
      expect(yield* body(received)).toMatchObject({
        eventKey: fixture.eventKey,
        opaqueRef: fixture.opaqueRef,
        state: "received",
      });
      expect(engine.listInbox()).toEqual([
        { ...expectedItem, state: "received" },
      ]);
      const read = yield* request(`${itemPath}/read`, "POST");
      expectPrivate(read, 200);
      expect(yield* body(read)).toMatchObject({ state: "read" });
      const repeated = yield* request(`${itemPath}/receipt`, "POST");
      expect(yield* body(repeated)).toMatchObject({ state: "read" });
      expect(yield* body(yield* request(inbox))).toEqual({
        items: [
          { ...expectedItem, readAtMs: expect.any(Number), state: "read" },
        ],
        optedOut: false,
      });
      const missing = yield* request(`${inbox}/missing/read`, "POST");
      expectPrivate(missing, 404);
      expect(yield* body(missing)).toEqual({ state: "not-found" });
    })
);

it.effect(
  "denies non-owner, cross-site, untrusted and unconfigured callers before access",
  () =>
    Effect.gen(function* () {
      const { engine, request } = yield* setup(enabled);
      const itemPath = `${inbox}/${fixture.eventKey}`;
      for (const [login, site] of [
        [null, "same-origin"],
        ["other@example.invalid", "same-origin"],
        [owner, "cross-site"],
      ] as const) {
        expectPrivate(yield* request(inbox, "GET", login, site), 403);
        expectPrivate(
          yield* request(`${itemPath}/receipt`, "POST", login, site),
          403
        );
        expectPrivate(
          yield* request(`${itemPath}/read`, "POST", login, site),
          403
        );
      }
      const untrusted = yield* setup({
        ...enabled,
        CONSOLE_TRUST_TAILNET_LOGIN: "false",
      });
      const noOwner = yield* setup({ ...enabled, CONSOLE_PERSONAL_OWNER: "" });
      expectPrivate(yield* untrusted.request(inbox), 403);
      expectPrivate(yield* noOwner.request(inbox), 403);
      expect(engine.getDiagnostics(fixture.eventKey)).toMatchObject({
        state: "unknown",
      });
    })
);

it.effect(
  "does not expose or acknowledge reminders by default or when explicitly opted out",
  () =>
    Effect.gen(function* () {
      const defaults = yield* setup();
      const explicitlyDisabled = yield* setup({
        CONSOLE_PERSONAL_REMINDERS_ENABLED: "false",
      });
      const optedOut = yield* setup(enabled, false);
      for (const { request } of [defaults, explicitlyDisabled, optedOut]) {
        const response = yield* request(inbox);
        expectPrivate(response, 200);
        expect(yield* body(response)).toEqual({ items: [], optedOut: true });
        for (const action of ["receipt", "read"]) {
          const post = yield* request(
            `${inbox}/${fixture.eventKey}/${action}`,
            "POST"
          );
          expectPrivate(post, 409);
          expect(yield* body(post)).toEqual({ optedOut: true });
        }
      }
      expectPrivate(yield* defaults.request(inbox, "GET", null), 403);
      expect(defaults.engine.getDiagnostics(fixture.eventKey)).toMatchObject({
        state: "unknown",
      });
    })
);
