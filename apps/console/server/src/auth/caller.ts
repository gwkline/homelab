// Caller identity for the console's RPC surface, ported from the legacy
// the previous UI caller contract and adapted to what
// an RPC middleware can see:
//
// - Bearer tokens for explicit machine callers, pairs read from
//   CONSOLE_AUTH_DIR/tokens on EVERY call so rotations apply without a
//   restart. The directory is independent of other app credentials.
// - Tailscale identity for people: `tailscale-user-login` rides the
//   initial WebSocket handshake's headers. The panel trusted it only on
//   the port its Tailscale ingress serves; an RPC middleware cannot see
//   local ports, so the trust is explicit configuration instead:
//   CONSOLE_TRUST_TAILNET_LOGIN=true states "this console sits behind the
//   tailnet ingress, which strips client-sent Tailscale-User-* headers".
//   With it off, a login header is refused like any unknown credential.
// - Ambient tailnet identity must not be spendable by another page: a
//   browser request authenticating by login must prove same-origin
//   (Sec-Fetch-Site, Origin as fallback), exactly like the panel.
//
// The Machines trial requires a Tailscale login and same-origin proof for
// every WebSocket read. The generic caller middleware remains available for
// future RPCs that need a named actor; it does not replace the handshake gate.
import { createHash, timingSafeEqual } from "node:crypto";
import path from "node:path";

import { Config, Context, Effect, FileSystem } from "effect";
import type { Headers as HeadersModule } from "effect/http";

import { Unauthorized } from "./unauthorized.ts";

// The caller a handler acts on behalf of: the identity the factory
// records as "requested by". Logins and token values never leave this
// module.
export interface CallerShape {
  readonly name: string;
}

export class Caller extends Context.Service<Caller, CallerShape>()(
  "console/Caller"
) {}

// Kubernetes label-value safe: the caller rides the Job's requested-by
// label.
const CALLER_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/u;

const parsePairs = (text: string) =>
  text.split(/[\n,]/u).flatMap((entry) => {
    const eq = entry.indexOf("=");
    const name = entry.slice(0, eq).trim();
    const credential = entry.slice(eq + 1).trim();
    return eq > 0 && CALLER_NAME_RE.test(name) && credential !== ""
      ? [{ credential, name }]
      : [];
  });

// A missing or unreadable secret means nobody is authenticated.
const readPairs = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* Effect.orElseSucceed(fs.readFileString(file), () => "");
  return parsePairs(text);
});

const sha256 = (value: string): Buffer =>
  createHash("sha256").update(value).digest();

const tokenCaller = Effect.fnUntraced(function* (
  authDir: string,
  token: string
) {
  const presented = sha256(token);
  let caller: string | null = null;
  // Fixed-length digests compared in constant time, over every entry.
  for (const { credential, name } of yield* readPairs(
    path.join(authDir, "tokens")
  )) {
    if (timingSafeEqual(sha256(credential), presented) && caller === null) {
      caller = name;
    }
  }
  return caller;
});

const userCaller = (authDir: string, login: string) =>
  Effect.map(
    readPairs(path.join(authDir, "users")),
    (pairs) =>
      pairs.find(
        ({ credential }) => credential.toLowerCase() === login.toLowerCase()
      )?.name ?? null
  );

// The Origin header's host, null when it names none.
const hostOf = (origin: string): string | null => {
  // slop: parsing untrusted header bytes is an adapter edge
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
};

// "same-origin" only on proof from the browser: Sec-Fetch-Site first,
// then Origin matched against the host this request actually served —
// the same-origin rule, which the parity suite pins. "unknown" is
// for clients that send neither header (curl, Executor).
const requestSite = (
  headers: HeadersModule.Headers
): "same-origin" | "cross-site" | "unknown" => {
  const fetchSite = headers["sec-fetch-site"];
  if (fetchSite !== undefined) {
    return fetchSite === "same-origin" ? "same-origin" : "cross-site";
  }
  const { origin } = headers;
  if (origin === undefined) {
    return "unknown";
  }
  const host = hostOf(origin);
  const served = headers.host ?? null;
  return host !== null && served !== null && host === served
    ? "same-origin"
    : "cross-site";
};

const bearerOf = (headers: HeadersModule.Headers): string | null => {
  const { authorization } = headers;
  return authorization === undefined
    ? null
    : (/^Bearer\s+(?<token>\S+)$/iu.exec(authorization)?.groups?.token ?? null);
};

// Resolved once when the middleware layer builds: the dedicated console
// auth directory and whether the tailnet login header may be
// trusted here.
export interface CallerAuth {
  readonly authDir: string;
  readonly trustTailnetLogin: boolean;
}

export const callerAuth: Effect.Effect<CallerAuth, Config.ConfigError> =
  Effect.all({
    authDir: Config.String("CONSOLE_AUTH_DIR").pipe(Config.withDefault("")),
    trustTailnetLogin: Config.Boolean("CONSOLE_TRUST_TAILNET_LOGIN").pipe(
      Config.withDefault(false)
    ),
  });

// Who is calling: a bearer token, or a tailnet login when this console
// states it sits behind the ingress. Anything else — no credential, an
// unknown one, a login without the trust flag, or a cross-site browser
// request — fails typed, and logins and tokens never appear in the
// reason.
export const callerFrom = Effect.fnUntraced(function* (
  auth: CallerAuth,
  headers: HeadersModule.Headers
) {
  const token = bearerOf(headers);
  if (token !== null) {
    const name = yield* tokenCaller(auth.authDir, token);
    if (name === null) {
      return yield* new Unauthorized({ reason: "invalid bearer token" });
    }
    return Caller.of({ name });
  }
  const login = headers["tailscale-user-login"];
  if (login !== undefined && login !== "") {
    if (!auth.trustTailnetLogin) {
      return yield* new Unauthorized({
        reason: "tailnet logins are not accepted by this console",
      });
    }
    const site = requestSite(headers);
    if (site !== "same-origin") {
      return yield* new Unauthorized({
        reason: "browser requests must come from the console page",
      });
    }
    const name = yield* userCaller(auth.authDir, login);
    if (name === null) {
      return yield* new Unauthorized({
        reason: "this login may not use the console",
      });
    }
    return Caller.of({ name });
  }
  return yield* new Unauthorized({
    reason: "send a bearer token or sign in through the tailnet",
  });
});

// The Machines trial exposes reads over the WebSocket itself, so its
// identity check runs on the HTTP upgrade request before any RPC frame is
// accepted. It deliberately accepts only a Tailscale login from the
// dedicated ingress, never a caller claim carried in an RPC message.
export const tailnetCallerFrom = Effect.fnUntraced(function* (
  auth: CallerAuth,
  headers: HeadersModule.Headers,
  options?: { readonly checkOrigin: boolean }
) {
  if (!auth.trustTailnetLogin) {
    return yield* new Unauthorized({
      reason: "tailnet logins are not accepted by this console",
    });
  }
  const login = headers["tailscale-user-login"];
  if (login === undefined || login === "") {
    return yield* new Unauthorized({
      reason: "sign in through the tailnet",
    });
  }
  if (
    requestSite(headers) !== "same-origin" ||
    (options?.checkOrigin === true &&
      headers.origin !== undefined &&
      (headers.host === undefined || hostOf(headers.origin) !== headers.host))
  ) {
    return yield* new Unauthorized({
      reason: "browser requests must come from the console page",
    });
  }
  const name = yield* userCaller(auth.authDir, login);
  if (name === null) {
    return yield* new Unauthorized({
      reason: "this login may not use the console",
    });
  }
  return Caller.of({ name });
});

// An allowlisted Console user is not necessarily the Photos owner.
const isNamedOwner = (
  auth: CallerAuth,
  headers: HeadersModule.Headers,
  owner: string
) =>
  Effect.suspend(() =>
    auth.authDir.trim() === "" || owner.trim() === ""
      ? new Unauthorized({ reason: "owner access is not configured" })
      : tailnetCallerFrom(auth, headers)
  ).pipe(
    Effect.flatMap(({ name }) => {
      if (name !== owner) {
        return Effect.succeed(false);
      }
      return Effect.map(
        readPairs(path.join(auth.authDir, "users")),
        (pairs) => {
          const matches = pairs.filter((pair) => pair.name === owner);
          return (
            matches.length === 1 &&
            matches[0]?.credential.toLowerCase() ===
              headers["tailscale-user-login"]?.toLowerCase()
          );
        }
      );
    }),
    Effect.catchTag("Unauthorized", () => Effect.succeed(false))
  );

// Both boundaries require a unique allowlisted same-origin owner.
export const isPhotosOwner = isNamedOwner;
export const isPersonalOwner = isNamedOwner;
