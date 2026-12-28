// The caller port, tested against real files in a temp directory: the
// panel's semantics carried onto the RPC surface — bearer tokens, the
// explicitly-trusted tailnet login, the cross-site refusal, and the
// typed refusal for every other caller.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
import { Headers } from "effect/http";
import { afterAll, assert } from "vitest";

import {
  CallerMiddleware,
  CallerMiddlewareLive,
} from "../server/src/auth/caller-middleware.ts";
import type { CallerAuth, CallerShape } from "../server/src/auth/caller.ts";
import { callerFrom, tailnetCallerFrom } from "../server/src/auth/caller.ts";
import type { Unauthorized } from "../server/src/auth/unauthorized.ts";

const authDir = mkdtempSync(path.join(tmpdir(), "console-auth-"));

const auth: CallerAuth = { authDir, trustTailnetLogin: true };

// The squashed failure of an effect that must fail: its tag and reason.
const unauthorized = (
  self: Effect.Effect<CallerShape, Unauthorized, FileSystem.FileSystem>
) =>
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
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("an unknown bearer token fails typed", () =>
  Effect.gen(function* () {
    writeFileSync(path.join(authDir, "tokens"), "op=dev-token\n");
    const failure = yield* unauthorized(
      callerFrom(auth, Headers.fromInput({ authorization: "Bearer wrong" }))
    );
    assert.include(failure, "Unauthorized: invalid bearer token");
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("no credential at all fails typed with the honest reason", () =>
  Effect.gen(function* () {
    const failure = yield* unauthorized(callerFrom(auth, Headers.empty));
    assert.include(failure, "Unauthorized: send a bearer token");
  }).pipe(Effect.provide(NodeFileSystem.layer))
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
    }).pipe(Effect.provide(NodeFileSystem.layer))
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
    }).pipe(Effect.provide(NodeFileSystem.layer))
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
    }).pipe(Effect.provide(NodeFileSystem.layer))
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
  }).pipe(Effect.provide(NodeFileSystem.layer))
);

it.effect("reads caller credentials through the injected filesystem", () => {
  const files = new Map([
    [path.join("fixture", "tokens"), "agent=fixture-token"],
    [path.join("fixture", "users"), "operator=operator@example.test"],
    [path.join("empty", "tokens"), ""],
  ]);
  const filesystem = FileSystem.layerNoop({
    readFileString: (file) => {
      const content = files.get(file);
      return content === undefined
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              method: "readFileString",
              module: "FileSystem",
              pathOrDescriptor: file,
            })
          )
        : Effect.succeed(content);
    },
  });
  const fixture = { authDir: "fixture", trustTailnetLogin: true };
  const bearer = Headers.fromInput({ authorization: "Bearer fixture-token" });
  const login = Headers.fromInput({
    "sec-fetch-site": "same-origin",
    "tailscale-user-login": "operator@example.test",
  });
  return Effect.gen(function* () {
    assert.deepEqual(yield* callerFrom(fixture, bearer), { name: "agent" });
    assert.deepEqual(yield* tailnetCallerFrom(fixture, login), {
      name: "operator",
    });
    assert.equal(
      yield* unauthorized(callerFrom({ ...fixture, authDir: "empty" }, bearer)),
      "Unauthorized: invalid bearer token"
    );
    assert.equal(
      yield* unauthorized(
        tailnetCallerFrom({ ...fixture, authDir: "missing" }, login)
      ),
      "Unauthorized: this login may not use the console"
    );
  }).pipe(Effect.provide(filesystem));
});

// The middleware resolves its configuration when the layer builds, so
// the auth directory and the tailnet trust are startup facts.
it.effect("the middleware layer builds from configuration", () =>
  Effect.gen(function* () {
    const middleware = yield* CallerMiddleware;
    assert.deepEqual(typeof middleware, "function");
  }).pipe(
    Effect.provide(
      CallerMiddlewareLive.pipe(Layer.provide(NodeFileSystem.layer))
    )
  )
);

// After all tests: the temp credentials directory goes away.
afterAll(() => {
  rmSync(authDir, { recursive: true, force: true });
});
