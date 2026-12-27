import { randomUUID } from "node:crypto";

import { Clock, Effect, Redacted } from "effect";

import {
  decodePage,
  decodeSession,
  decodeToken,
  failure,
  owns,
} from "./contract.ts";
import type {
  ApprovedBinding,
  IngestionFailure,
  TransportLimits,
} from "./contract.ts";

interface Session {
  readonly expiresAt: number;
  readonly headCursor: number;
  readonly id: Redacted.Redacted<string>;
  readonly token: Redacted.Redacted<string>;
}

export const fixtureOrigin = (value: string) =>
  Effect.try({
    catch: () => failure("InvalidConfiguration"),
    try: () => {
      const url = new URL(value);
      if (
        url.protocol !== "http:" ||
        url.hostname !== "127.0.0.1" ||
        url.port === "" ||
        url.pathname !== "/" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        throw new Error("Invalid fixture origin");
      }
      return url.origin;
    },
  });

const responseFailure = (
  status: number,
  initializing: boolean
): IngestionFailure => {
  if (status === 401 || status === 403) {
    return initializing ? "InvalidCredentials" : "SessionRejected";
  }
  if (status === 409) {
    return "SessionRejected";
  }
  if (status === 410) {
    return "SessionExpired";
  }
  if (status === 429) {
    return "RateLimited";
  }
  if (status >= 500) {
    return "UnavailableGateway";
  }
  return "RequestRejected";
};

const retryable = (reason: IngestionFailure) =>
  reason === "RateLimited" ||
  reason === "UnavailableGateway" ||
  reason === "RequestTimeout";

const retryAfterMs = (header: string | null, now: number) => {
  if (header === null) {
    return 0;
  }
  if (/^\d+$/u.test(header)) {
    return Number(header) * 1000;
  }
  const date = Date.parse(header);
  return Number.isNaN(date) ? 0 : Math.max(date - now, 0);
};

export const createClient = (
  http: typeof fetch,
  origin: string,
  binding: ApprovedBinding,
  limits: TransportLimits
) => {
  let nextRequestAt = 0;
  let rateLimitedUntil = 0;

  const request = Effect.fnUntraced(function* request(
    path: "/v2/session" | "/v2/results",
    headers: Record<string, string>,
    body: object,
    expiresAt = Infinity
  ) {
    for (let attempt = 0; ; attempt += 1) {
      const now = yield* Clock.currentTimeMillis;
      if (now >= expiresAt) {
        return yield* failure("SessionExpired");
      }
      if (rateLimitedUntil - now > limits.maxRetryDelayMs) {
        return yield* failure("RateLimited");
      }
      const wait = Math.max(nextRequestAt - now, rateLimitedUntil - now, 0);
      if (now + wait >= expiresAt) {
        return yield* failure("SessionExpired");
      }
      if (wait > 0) {
        yield* Effect.sleep(wait);
      }
      const started = yield* Clock.currentTimeMillis;
      if (started >= expiresAt) {
        return yield* failure("SessionExpired");
      }
      nextRequestAt = started + limits.minRequestIntervalMs;

      const result = yield* Effect.tryPromise({
        catch: () => failure("UnavailableGateway"),
        try: async (signal) => {
          const response = await http(`${origin}${path}`, {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json", ...headers },
            method: "POST",
            redirect: "manual",
            signal,
          });
          if (response.status === 200) {
            return {
              bytes: await response.arrayBuffer(),
              status: response.status,
            };
          }
          void response.body?.cancel().catch(() => null);
          return {
            retryAfter: response.headers.get("retry-after"),
            status: response.status,
          };
        },
      }).pipe(
        Effect.timeoutOrElse({
          duration: Math.min(limits.timeoutMs, expiresAt - started),
          orElse: () =>
            Effect.fail(
              failure(
                expiresAt - started <= limits.timeoutMs
                  ? "SessionExpired"
                  : "RequestTimeout"
              )
            ),
        }),
        Effect.result
      );
      const finished = yield* Clock.currentTimeMillis;
      if (finished >= expiresAt) {
        return yield* failure("SessionExpired");
      }
      if (result._tag === "Success") {
        const response = result.success;
        if ("bytes" in response && response.bytes !== undefined) {
          const bytes = response.bytes;
          return yield* Effect.try({
            catch: () => failure("MalformedResponse"),
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          });
        }
        const reason = responseFailure(response.status, path === "/v2/session");
        const retryAfter = response.retryAfter ?? null;
        if (
          reason === "RateLimited" ||
          (response.status === 503 && retryAfter !== null)
        ) {
          rateLimitedUntil = finished + retryAfterMs(retryAfter, finished);
        }
        if (!retryable(reason) || attempt >= limits.maxRetries) {
          return yield* failure(reason);
        }
      } else if (
        !retryable(result.failure.reason) ||
        attempt >= limits.maxRetries
      ) {
        return yield* result.failure;
      }
    }
  });

  const scope = { ownerId: binding.ownerId, sourceId: binding.sourceId };

  const initialize = Effect.fnUntraced(function* initialize(
    credentials: Redacted.Redacted<string>
  ) {
    const token = yield* decodeToken(Redacted.value(credentials)).pipe(
      Effect.mapError(() => failure("InvalidCredentials"))
    );
    const body = yield* request(
      "/v2/session",
      {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
      },
      { ...scope, version: "v2" }
    );
    const frame = yield* decodeSession(body).pipe(
      Effect.mapError(() => failure("MalformedResponse"))
    );
    if (frame.status !== "ok") {
      return yield* failure(
        frame.status === "expired" ? "SessionExpired" : "SessionRejected"
      );
    }
    if (!owns(binding, frame)) {
      return yield* failure("WrongSource");
    }
    if (frame.expiresAt <= (yield* Clock.currentTimeMillis)) {
      return yield* failure("SessionExpired");
    }
    return {
      expiresAt: frame.expiresAt,
      headCursor: frame.headCursor,
      id: Redacted.make(frame.sessionId),
      token: Redacted.make(frame.sessionToken),
    } satisfies Session;
  });

  const list = Effect.fnUntraced(function* list(
    session: Session,
    cursor: number
  ) {
    const body = yield* request(
      "/v2/results",
      {
        authorization: `Bearer ${Redacted.value(session.token)}`,
      },
      {
        ...scope,
        cursor,
        sessionId: Redacted.value(session.id),
        version: "v2",
      },
      session.expiresAt
    );
    const frame = yield* decodePage(body).pipe(
      Effect.mapError(() => failure("MalformedResponse"))
    );
    if (frame.status !== "ok") {
      return yield* failure(
        frame.status === "expired" ? "SessionExpired" : "SessionRejected"
      );
    }
    if (!owns(binding, frame)) {
      return yield* failure("WrongSource");
    }
    if (frame.truncated) {
      return yield* failure("TruncatedResponse");
    }
    if (frame.logEnvelope.itemCount !== frame.items.length) {
      return yield* failure("MalformedResponse");
    }
    return frame;
  });

  return { initialize, list };
};
