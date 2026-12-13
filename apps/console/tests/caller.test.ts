// The caller port, tested against real files in a temp directory: the
// panel's semantics carried onto the RPC surface — bearer tokens, the
// explicitly-trusted tailnet login, the cross-site refusal, and the
// typed refusal for every other caller.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Headers } from "effect/http";
import { afterAll, assert } from "vitest";

import {
  CallerMiddleware,
  CallerMiddlewareLive,
} from "../server/src/auth/caller-middleware.ts";
import type { CallerAuth, CallerShape } from "../server/src/auth/caller.ts";
import { callerFrom } from "../server/src/auth/caller.ts";
import type { Unauthorized } from "../server/src/auth/unauthorized.ts";

const authDir = mkdtempSync(path.join(tmpdir(), "console-auth-"));

const auth: CallerAuth = { authDir, trustTailnetLogin: true };

// The squashed failure of an effect that must fail: its tag and reason.
const unauthorized = (self: Effect.Effect<CallerShape, Unauthorized>) =>
  Effect.gen(function* () {
    // Flip: the typed error becomes the value; a success fails loudly
    // with the caller, which no assertion in this file expects.
    const failure = yield* Effect.flip(self);
    return `${failure._tag}: ${failure.reason}`;
  });

it.effect("a valid bearer token names the caller", () =>
  Effect.gen(function* () {
    writeFileSync(path.join(authDir, "tokens"), "op=dev-token\n");
    const caller = yield* callerFrom(
      auth,
      Headers.fromInput({ authorization: "Bearer dev-token" })
    );
    assert.deepEqual(caller, { name: "op" });
  })
);

it.effect("an unknown bearer token fails typed", () =>
  Effect.gen(function* () {
    writeFileSync(path.join(authDir, "tokens"), "op=dev-token\n");
    const failure = yield* unauthorized(
      callerFrom(auth, Headers.fromInput({ authorization: "Bearer wrong" }))
    );
    assert.include(failure, "Unauthorized: invalid bearer token");
  })
);

it.effect("no credential at all fails typed with the honest reason", () =>
  Effect.gen(function* () {
    const failure = yield* unauthorized(callerFrom(auth, Headers.empty));
    assert.include(failure, "Unauthorized: send a bearer token");
  })
);

it.effect(
  "a tailnet login is refused when this console does not trust it",
  () =>
    Effect.gen(function* () {
      const failure = yield* unauthorized(
        callerFrom(
          { authDir, trustTailnetLogin: false },
          Headers.fromInput({ "tailscale-user-login": "gavin@example.com" })
        )
      );
      assert.include(failure, "Unauthorized: tailnet logins are not accepted");
    })
);

it.effect(
  "a trusted tailnet login names the caller, matched case-insensitively",
  () =>
    Effect.gen(function* () {
      writeFileSync(path.join(authDir, "users"), "Gavin=gavin@example.com\n");
      const caller = yield* callerFrom(
        auth,
        Headers.fromInput({
          "sec-fetch-site": "same-origin",
          "tailscale-user-login": "GAVIN@example.com",
        })
      );
      assert.deepEqual(caller, { name: "Gavin" });
    })
);

it.effect(
  "a cross-site browser request cannot spend ambient tailnet identity",
  () =>
    Effect.gen(function* () {
      writeFileSync(path.join(authDir, "users"), "Gavin=gavin@example.com\n");
      const failure = yield* unauthorized(
        callerFrom(
          auth,
          Headers.fromInput({
            "sec-fetch-site": "cross-site",
            "tailscale-user-login": "gavin@example.com",
          })
        )
      );
      assert.include(failure, "Unauthorized: browser requests");
    })
);

it.effect("a login the users file does not know fails typed", () =>
  Effect.gen(function* () {
    writeFileSync(path.join(authDir, "users"), "Gavin=gavin@example.com\n");
    const failure = yield* unauthorized(
      callerFrom(
        auth,
        Headers.fromInput({
          "sec-fetch-site": "same-origin",
          "tailscale-user-login": "stranger@example.com",
        })
      )
    );
    assert.include(failure, "may not use the console");
  })
);

// The middleware resolves its configuration when the layer builds, so
// the auth directory and the tailnet trust are startup facts.
it.effect("the middleware layer builds from configuration", () =>
  Effect.gen(function* () {
    const middleware = yield* CallerMiddleware;
    assert.deepEqual(typeof middleware, "function");
  }).pipe(Effect.provide(CallerMiddlewareLive))
);

// After all tests: the temp credentials directory goes away.
afterAll(() => {
  rmSync(authDir, { recursive: true, force: true });
});
