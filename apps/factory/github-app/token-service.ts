// GitHub App installation-token service. An RS256 app JWT is exchanged for a
// one-hour installation token, cached in memory per permission set and
// refreshed `refreshMarginMs` before expiry. Each request may narrow the
// app's installed permissions; GitHub issues exactly what was requested.
//
// The public surface stays promise-based because the collector loop and the
// mint CLI still call it that way. The wire answer is decoded with a Schema
// and every failure is a tagged error, so moving the callers onto an Effect
// service later does not change the exchange.
import { createSign } from "node:crypto";

import { Clock, Data, Result, Schema } from "effect";

export interface AppCredentials {
  appId: string;
  installationId: string;
  /** PEM-encoded PKCS#1 or PKCS#8 private key. */
  privateKey: string;
}

// GitHub grants exactly "read" or "write" per permission; keeping the level as
// a Schema literal stops a typo from reaching the request body.
export const PermissionLevelSchema = Schema.Literals(["read", "write"]);
export type PermissionLevel = typeof PermissionLevelSchema.Type;
export type PermissionRequest = Record<string, PermissionLevel>;

export interface InstallationToken {
  token: string;
  expiresAt: Date;
  /** The permission set this token was minted for ({} = full app grant). */
  permissions: PermissionRequest;
}

export interface TokenServiceOptions {
  /** GitHub REST API root. Override for tests / GHES. */
  apiBase?: string;
  /** Injectable fetch so tests can mock the JWT/token exchange. */
  fetchImpl?: typeof fetch;
  /** Injectable clock (ms since epoch) for expiry-aware cache tests. */
  now?: () => number;
  /** Refresh a cached token this long before its expiry (default 5 min). */
  refreshMarginMs?: number;
}

export interface TokenService {
  getToken: (request?: PermissionRequest) => Promise<InstallationToken>;
  /** Drop every cached token (e.g. after a revocation). */
  clear: () => void;
}

// The failure kinds a caller must tell apart: config is a bad credential,
// network never reached GitHub, http is a refusal status, and decode means
// the answer broke the API contract. Messages never carry the JWT, the
// minted token, or a response body, so they are safe to log.
export const TokenFailureKindSchema = Schema.Literals([
  "config",
  "decode",
  "http",
  "network",
]);
export type TokenFailureKind = typeof TokenFailureKindSchema.Type;

export class GitHubAppTokenError extends Data.TaggedError(
  "GitHubAppTokenError"
)<{
  readonly kind: TokenFailureKind;
  readonly message: string;
}> {}

const tokenError = (
  kind: TokenFailureKind,
  message: string
): GitHubAppTokenError => new GitHubAppTokenError({ kind, message });

interface ResolvedOptions {
  apiBase: string;
  fetchImpl: typeof fetch;
  now: () => number;
  refreshMarginMs: number;
}

// GitHub caps app JWT lifetime at 10 minutes; 9 leaves headroom for skew.
const JWT_TTL_S = 540;
const JWT_CLOCK_SKEW_S = 60;
const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_REFRESH_MARGIN_MS = 5 * 60_000;

// The live clock is the Clock service's default implementation, so the
// service keeps a single clock abstraction and tests replace it through
// `now` without touching module state.
const liveClock = Clock.Clock.defaultValue();

const encodeBase64Url = (value: string | Buffer): string =>
  (typeof value === "string" ? Buffer.from(value, "utf-8") : value).toString(
    "base64url"
  );

/**
 * Signs a GitHub App JWT (RS256) valid from `nowMs - 60s` for 9 minutes.
 * Claim shape per https://docs.github.com/en/apps/creating-github-apps
 */
export const signAppJwt = (app: AppCredentials, nowMs: number): string => {
  const header = { alg: "RS256", typ: "JWT" };
  const issuedAt = Math.floor(nowMs / 1000) - JWT_CLOCK_SKEW_S;
  const payload = {
    exp: issuedAt + JWT_TTL_S,
    iat: issuedAt,
    iss: app.appId,
  };
  const signingInput = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(payload))}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(app.privateKey);
  return `${signingInput}.${encodeBase64Url(signature)}`;
};

const cacheKey = (request: PermissionRequest): string =>
  Object.keys(request)
    .toSorted()
    .map((name) => `${name}:${request[name]}`)
    .join(",");

// The exchange answer is untrusted input: decode the two fields the service
// needs instead of asserting the JSON shape. `DateFromString` rejects an
// invalid expiry rather than caching a token until an invented time.
const TokenField = Schema.Struct({ token: Schema.NonEmptyString });
const ExpiryField = Schema.Struct({ expires_at: Schema.DateFromString });

/**
 * Mints one installation token via
 * POST /app/installations/{id}/access_tokens.
 */
export const mintInstallationToken = async (
  app: AppCredentials,
  request: PermissionRequest | undefined,
  options: ResolvedOptions
): Promise<InstallationToken> => {
  const jwt = signAppJwt(app, options.now());
  const base = options.apiBase.replace(/\/+$/u, "");
  const url = `${base}/app/installations/${encodeURIComponent(app.installationId)}/access_tokens`;
  const init: RequestInit = {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${jwt}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    method: "POST",
  };
  if (request) {
    init.body = JSON.stringify({ permissions: request });
  }
  let response: Response;
  try {
    response = await options.fetchImpl(url, init);
  } catch {
    throw tokenError(
      "network",
      `github app token exchange failed: network error reaching ${base}`
    );
  }
  if (!response.ok) {
    throw tokenError(
      "http",
      `github app token exchange failed (HTTP ${response.status})`
    );
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw tokenError(
      "decode",
      "github app token exchange returned a malformed body"
    );
  }
  const decodedToken = Schema.decodeUnknownResult(TokenField)(raw);
  if (Result.isFailure(decodedToken)) {
    throw tokenError("decode", "github app token exchange returned no token");
  }
  const decodedExpiry = Schema.decodeUnknownResult(ExpiryField)(raw);
  if (Result.isFailure(decodedExpiry)) {
    throw tokenError(
      "decode",
      "github app token exchange returned no valid expiry"
    );
  }
  return {
    expiresAt: Result.getOrThrow(decodedExpiry).expires_at,
    permissions: request ?? {},
    token: Result.getOrThrow(decodedToken).token,
  };
};

const resolveCredentials = (app: AppCredentials): AppCredentials => {
  if (typeof app.appId !== "string" || app.appId.length === 0) {
    throw tokenError("config", "github app credentials: appId is required");
  }
  if (
    typeof app.installationId !== "string" ||
    app.installationId.length === 0
  ) {
    throw tokenError(
      "config",
      "github app credentials: installationId is required"
    );
  }
  if (
    typeof app.privateKey !== "string" ||
    !app.privateKey.includes("PRIVATE KEY")
  ) {
    throw tokenError(
      "config",
      "github app credentials: PEM private key is required"
    );
  }
  return app;
};

const resolveOptions = (options: TokenServiceOptions): ResolvedOptions => ({
  apiBase: options.apiBase ?? DEFAULT_API_BASE,
  fetchImpl: options.fetchImpl ?? fetch,
  now: options.now ?? (() => liveClock.currentTimeMillisUnsafe()),
  refreshMarginMs: options.refreshMarginMs ?? DEFAULT_REFRESH_MARGIN_MS,
});

export const createTokenService = (
  app: AppCredentials,
  options: TokenServiceOptions = {}
): TokenService => {
  const credentials = resolveCredentials(app);
  const resolved = resolveOptions(options);
  const cache = new Map<string, InstallationToken>();
  return {
    clear: (): void => {
      cache.clear();
    },
    getToken: async (request = {}): Promise<InstallationToken> => {
      const key = cacheKey(request);
      const cached = cache.get(key);
      if (
        cached &&
        resolved.now() < cached.expiresAt.getTime() - resolved.refreshMarginMs
      ) {
        return cached;
      }
      const narrowed = Object.keys(request).length > 0 ? request : undefined;
      const minted = await mintInstallationToken(
        credentials,
        narrowed,
        resolved
      );
      const entry: InstallationToken = {
        expiresAt: minted.expiresAt,
        permissions: request,
        token: minted.token,
      };
      cache.set(key, entry);
      return entry;
    },
  };
};
