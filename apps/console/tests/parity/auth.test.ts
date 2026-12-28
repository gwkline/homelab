// Parity: the panel's mutating-route auth (apps/panel/tests/auth.test.ts)
// carried onto the console's RPC caller middleware. The panel decided per
// request across two listeners; the console decides per rpc on one surface,
// with the tailnet trust stated in configuration instead of a local port,
// and every mutation declares the middleware (mutating-auth.test.ts proves
// that). What remains to pin is the decision itself: a bearer token, a
// trusted tailnet login that proves same-origin, a cross-site refusal, and
// a typed reason for every other caller.
//
// The panel's two origin protections ride the caller's own requestSite:
// Origin judges browsers without Fetch Metadata, and ambient identity needs
// same-origin proof, not merely the absence of cross-site proof. The
// matching-Origin case carries the host header the panel's HTTP layer set.
// The panel's application/json refusal (415) has no analogue: it kept a
// cross-site HTML
// form's simple text/plain POST from a handler, while the console's
// mutations ride one framed WebSocket.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Headers } from "effect/http";
import { afterAll, assert } from "vitest";

import type { CallerAuth } from "../../server/src/auth/caller.ts";
import { callerFrom } from "../../server/src/auth/caller.ts";

// Fixtures mirror the panel's Secret panel-auth: three machine tokens and
// the one tailnet login the users file admits.
const TOKENS = {
  hermes: "hermes-token",
  t3code: "t3code-token",
  tester: "tester-token",
} as const;
const ALLOWED_LOGIN = "operator@example.com";

const authDir = mkdtempSync(path.join(tmpdir(), "console-parity-auth-"));
writeFileSync(
  path.join(authDir, "tokens"),
  Object.entries(TOKENS)
    .map(([name, token]) => `${name}=${token}`)
    .join("\n")
);
writeFileSync(path.join(authDir, "users"), `operator=${ALLOWED_LOGIN}\n`);

// The two listeners collapse to one flag: the console sits behind the
// tailnet ingress (trusted) or it does not (untrusted).
const trusted: CallerAuth = { authDir, trustTailnetLogin: true };
const untrusted: CallerAuth = { authDir, trustTailnetLogin: false };

type Input = Parameters<typeof callerFrom>[1];

// The observable decision: the caller a handler would act for, or the
// reason the middleware refused to name one.
type Decision =
  | { readonly caller: string; readonly ok: true }
  | { readonly ok: false; readonly reason: string };

const decide = (auth: CallerAuth, input: Input): Effect.Effect<Decision> =>
  Effect.match(callerFrom(auth, input), {
    onFailure: (failure): Decision => ({ ok: false, reason: failure.reason }),
    onSuccess: (caller): Decision => ({ caller: caller.name, ok: true }),
  }).pipe(Effect.provide(NodeFileSystem.layer));

const expectRefused = (decision: Decision, reason: string): void => {
  assert.equal(decision.ok, false, "expected the caller to be refused");
  assert.include(decision.ok ? "" : decision.reason, reason);
};

const expectNamed = (decision: Decision, name: string): void => {
  assert.equal(decision.ok, true, "expected the caller to be accepted");
  assert.equal(decision.ok ? decision.caller : null, name);
};

const json = { "content-type": "application/json" } as const;

it.effect("a cross-site page cannot spend a tailnet login", () =>
  Effect.gen(function* () {
    // The panel answered 403 before it even looked at the body.
    const decision = yield* decide(
      trusted,
      Headers.fromInput({
        "sec-fetch-site": "cross-site",
        "tailscale-user-login": ALLOWED_LOGIN,
      })
    );
    expectRefused(decision, "browser requests must come from the console page");
  })
);

it.effect(
  "a browser without Fetch Metadata is refused by its Origin (gap: Origin is not consulted)",
  () =>
    Effect.gen(function* () {
      // The panel answered 403: an evil Origin with no Sec-Fetch-Site is a
      // cross-site caller, not an unknown one.
      const decision = yield* decide(
        trusted,
        Headers.fromInput({
          origin: "https://evil.example",
          "tailscale-user-login": ALLOWED_LOGIN,
        })
      );
      expectRefused(
        decision,
        "browser requests must come from the console page"
      );
    })
);

it.effect(
  "ambient identity without same-origin proof is refused (gap: unknown is accepted)",
  () =>
    Effect.gen(function* () {
      // The panel answered 403: a login with neither Sec-Fetch-Site nor
      // Origin is ambient identity without proof, so a curl on a tailnet
      // device acted as its owner.
      const decision = yield* decide(
        trusted,
        Headers.fromInput({ "tailscale-user-login": ALLOWED_LOGIN })
      );
      expectRefused(
        decision,
        "browser requests must come from the console page"
      );
    })
);

it.effect("an anonymous caller is refused on either entry point", () =>
  Effect.gen(function* () {
    for (const auth of [trusted, untrusted]) {
      const silence = yield* decide(auth, Headers.empty);
      expectRefused(
        silence,
        "send a bearer token or sign in through the tailnet"
      );
      // A same-origin proof is not a credential on its own.
      const proved = yield* decide(
        auth,
        Headers.fromInput({ "sec-fetch-site": "same-origin" })
      );
      expectRefused(
        proved,
        "send a bearer token or sign in through the tailnet"
      );
    }
  })
);

it.effect(
  "a tailnet login is ignored where the console does not trust it",
  () =>
    Effect.gen(function* () {
      // The panel only read the header on its tailnet port; the console
      // replaces that port check with the explicit trust flag.
      const decision = yield* decide(
        untrusted,
        Headers.fromInput({
          "sec-fetch-site": "same-origin",
          "tailscale-user-login": ALLOWED_LOGIN,
        })
      );
      expectRefused(
        decision,
        "tailnet logins are not accepted by this console"
      );
    })
);

it.effect("an unknown bearer token is refused, whatever the trust", () =>
  Effect.gen(function* () {
    for (const auth of [trusted, untrusted]) {
      const decision = yield* decide(
        auth,
        Headers.fromInput({
          ...json,
          authorization: "Bearer not-a-token",
        })
      );
      expectRefused(decision, "invalid bearer token");
    }
  })
);

it.effect("a login outside the allowlist is refused", () =>
  Effect.gen(function* () {
    const decision = yield* decide(
      trusted,
      Headers.fromInput({
        "sec-fetch-site": "same-origin",
        "tailscale-user-login": "stranger@example.com",
      })
    );
    expectRefused(decision, "may not use the console");
  })
);

it.effect("the console page's same-origin request names its caller", () =>
  Effect.gen(function* () {
    // The panel answered 200 and recorded the name from the users file.
    const decision = yield* decide(
      trusted,
      Headers.fromInput({
        ...json,
        "sec-fetch-site": "same-origin",
        "tailscale-user-login": ALLOWED_LOGIN,
      })
    );
    expectNamed(decision, "operator");
  })
);

it.effect("a matching Origin is accepted when Fetch Metadata is absent", () =>
  Effect.gen(function* () {
    // Both stacks accept this: the Origin's host matches the host the
    // request is served on — the header the panel's HTTP layer always
    // set, carried explicitly here because the middleware sees headers
    // only.
    const decision = yield* decide(
      trusted,
      Headers.fromInput({
        ...json,
        host: "console.example",
        origin: "https://console.example",
        "tailscale-user-login": ALLOWED_LOGIN,
      })
    );
    expectNamed(decision, "operator");
  })
);

it.effect("a bearer token names its caller, not a spoofed requested-by", () =>
  Effect.gen(function* () {
    // The panel recorded the name from Secret panel-auth and ignored any
    // body or header claim, so the factory's requested-by label cannot be
    // chosen by the caller.
    const decision = yield* decide(
      trusted,
      Headers.fromInput({
        ...json,
        authorization: `Bearer ${TOKENS.tester}`,
        "x-factory-requested-by": "spoofed",
      })
    );
    expectNamed(decision, "tester");
  })
);

// After all tests: the temp credentials directory goes away.
afterAll(() => {
  rmSync(authDir, { force: true, recursive: true });
});
