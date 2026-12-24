// OAuth transport: the in-cluster target. Exchanges a Gmail OAuth
// refresh token for an access token against oauth2.googleapis.com,
// caches it until expiry, and then speaks Gmail REST at
// gmail.googleapis.com/gmail/v1/users/me/messages directly through the
// repo's @effect/platform HttpClient — no new dependencies, no
// elicitation pause (the same verify-by-readback step still runs in the
// pipeline). Credentials come from GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET
// and GMAIL_REFRESH_TOKEN; none is ever logged.
import { Cause, Clock, Config, Effect, Layer, Ref, Schema } from "effect";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import type { GmailMessage } from "../domain.ts";
import { gmailFailure, TriageError } from "../domain.ts";
import { GmailTransport } from "./transport.ts";
import type { GmailTransportService, LabelsReadback } from "./transport.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
// Refresh a little before the reported expiry so a cached token never
// answers a request already past it.
const EXPIRY_SKEW_MILLIS = 30_000;
const PAGE_SIZE = 100;

interface TokenCache {
  readonly expiresAt: number;
  readonly token: string;
}

const failure = (message: string): TriageError => gmailFailure(message);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Raw JSON from an untrusted body: parse in the error channel, the
// repo's decode-boundary idiom.
const decodeJsonText = (bodyText: string) =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(bodyText);

interface Envelope {
  readonly bodyText: string;
  readonly status: number;
}

const execute = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest
): Effect.Effect<Envelope, TriageError> =>
  Effect.gen(function* callGmail() {
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.mapError((error) =>
          gmailFailure(`gmail request failed: ${String(error._tag)}`)
        )
      );
    const bodyText = yield* response.text.pipe(
      Effect.mapError(() => failure("gmail: response body read failed"))
    );
    return { bodyText, status: response.status };
  });

// A JSON GET/POST that treats any non-2xx as a failure carrying the
// status and a trimmed body.
const gmailRest = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest
): Effect.Effect<Record<string, unknown>, TriageError> =>
  Effect.gen(function* callRest() {
    const { bodyText, status } = yield* execute(http, request);
    if (status < 200 || status >= 300) {
      return yield* failure(
        `gmail answered ${status}: ${bodyText.slice(0, 160)}`
      );
    }
    if (bodyText.trim() === "") {
      return {};
    }
    const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
      Effect.mapError(() => failure("gmail response was not JSON"))
    );
    return isRecord(parsed) ? parsed : {};
  });

export const OAuthGmail = Layer.effect(
  GmailTransport,
  Effect.gen(function* buildOAuthTransport() {
    const clientId = yield* Config.String("GMAIL_CLIENT_ID");
    const clientSecret = yield* Config.String("GMAIL_CLIENT_SECRET");
    const refreshToken = yield* Config.String("GMAIL_REFRESH_TOKEN");
    const http = yield* HttpClient.HttpClient;

    const cache = yield* Ref.make<TokenCache | null>(null);

    // POST the refresh-token grant and cache the access token until
    // (just before) expiry.
    const accessToken = Effect.fnUntraced(function* accessToken() {
      const now = yield* Clock.currentTimeMillis;
      const current = yield* Ref.get(cache);
      if (current !== null && current.expiresAt > now) {
        return current.token;
      }
      const request = HttpClientRequest.make("POST")(TOKEN_URL).pipe(
        HttpClientRequest.setHeaders({
          "content-type": "application/x-www-form-urlencoded",
        }),
        HttpClientRequest.setBody(
          HttpBody.urlParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          })
        )
      );
      const { bodyText, status } = yield* execute(http, request);
      if (status < 200 || status >= 300) {
        return yield* failure(
          `oauth token endpoint answered ${status}: ${bodyText.slice(0, 160)}`
        );
      }
      const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
        Effect.mapError(() =>
          failure("oauth token endpoint returned invalid JSON")
        )
      );
      if (!isRecord(parsed) || typeof parsed.access_token !== "string") {
        return yield* failure("oauth token response missing access_token");
      }
      const expiresIn =
        typeof parsed.expires_in === "number" ? parsed.expires_in : 3600;
      const token: TokenCache = {
        expiresAt: now + expiresIn * 1000 - EXPIRY_SKEW_MILLIS,
        token: parsed.access_token,
      };
      yield* Ref.set(cache, token);
      return token.token;
    });

    const authorized = (
      method: "GET" | "POST",
      url: string,
      body?: Record<string, unknown>
    ): Effect.Effect<HttpClientRequest.HttpClientRequest, TriageError> =>
      Effect.gen(function* buildRequest() {
        const token = yield* accessToken();
        const request: HttpClientRequest.HttpClientRequest =
          HttpClientRequest.make(method)(url).pipe(
            HttpClientRequest.setHeaders({
              authorization: `Bearer ${token}`,
              ...(body === undefined
                ? {}
                : { "content-type": "application/json" }),
            })
          );
        if (body === undefined) {
          return request;
        }
        return yield* HttpClientRequest.bodyJson(request, body).pipe(
          Effect.mapError(() => failure("gmail: request encode failed"))
        );
      });

    const listUrl = (query: string, pageToken: string | null): string => {
      const params = new URLSearchParams({
        maxResults: String(PAGE_SIZE),
        q: query,
      });
      if (pageToken !== null) {
        params.set("pageToken", pageToken);
      }
      return `${MESSAGES_URL}?${params.toString()}`;
    };

    const metaUrl = (id: string): string => {
      const params = new URLSearchParams();
      params.set("format", "metadata");
      params.append("metadataHeaders", "From");
      params.append("metadataHeaders", "Subject");
      return `${MESSAGES_URL}/${id}?${params.toString()}`;
    };

    const header = (message: Record<string, unknown>, name: string): string => {
      const payload = isRecord(message.payload) ? message.payload : {};
      const headers = Array.isArray(payload.headers) ? payload.headers : [];
      for (const candidate of headers) {
        if (
          isRecord(candidate) &&
          typeof candidate.name === "string" &&
          candidate.name.toLowerCase() === name &&
          typeof candidate.value === "string"
        ) {
          return candidate.value;
        }
      }
      return "";
    };

    const readMessage = (
      id: string
    ): Effect.Effect<GmailMessage, TriageError> =>
      Effect.gen(function* readOne() {
        const request = yield* authorized("GET", metaUrl(id));
        const message = yield* gmailRest(http, request);
        const labels = Array.isArray(message.labelIds)
          ? message.labelIds.filter(
              (label): label is string => typeof label === "string"
            )
          : [];
        return {
          from: header(message, "from"),
          id,
          labelIds: labels,
          snippet: typeof message.snippet === "string" ? message.snippet : "",
          subject: header(message, "subject"),
        };
      });

    const service: GmailTransportService = {
      // batchModify removing exactly ["INBOX"]; UNREAD is never touched.
      // No pause in this transport.
      batchModify: (ids) =>
        Effect.gen(function* oauthBatchModify() {
          if (ids.length === 0) {
            return;
          }
          const request = yield* authorized(
            "POST",
            `${MESSAGES_URL}/batchModify`,
            {
              ids: [...ids],
              removeLabelIds: ["INBOX"],
            }
          );
          const { bodyText, status } = yield* execute(http, request);
          if (status < 200 || status >= 300) {
            return yield* failure(
              `batchModify answered ${status}: ${bodyText.slice(0, 160)}`
            );
          }
        }),
      labelsFor: (ids) =>
        Effect.gen(function* oauthLabelsFor() {
          // read back current labels for verification; a per-id read
          // error is a verification failure, not a transport failure.
          const out: LabelsReadback[] = [];
          for (const id of ids) {
            const result = yield* Effect.exit(readMessage(id));
            if (result._tag === "Failure") {
              const { cause } = result;
              const squashed = Cause.squash(cause);
              out.push({
                err:
                  squashed instanceof TriageError
                    ? squashed.message.slice(0, 90)
                    : "readback failed",
                id,
              });
              continue;
            }
            out.push({ id, labels: result.value.labelIds });
          }
          return out;
        }),

      // list inbox ids for the query, paginating up to the cap.
      listIds: (query, cap) =>
        Effect.gen(function* oauthListIds() {
          const ids: string[] = [];
          let pageToken: string | null = null;
          while (ids.length < cap) {
            const request = yield* authorized("GET", listUrl(query, pageToken));
            const page: Record<string, unknown> = yield* gmailRest(
              http,
              request
            );
            const messages = Array.isArray(page.messages) ? page.messages : [];
            for (const message of messages) {
              if (isRecord(message) && typeof message.id === "string") {
                ids.push(message.id);
              }
            }
            pageToken =
              typeof page.nextPageToken === "string"
                ? page.nextPageToken
                : null;
            if (pageToken === null) {
              break;
            }
          }
          return ids.slice(0, cap);
        }),
      metadata: (ids) =>
        Effect.gen(function* oauthMetadata() {
          const out: GmailMessage[] = [];
          for (const id of ids) {
            out.push(yield* readMessage(id));
          }
          return out;
        }),
    };

    return service;
  })
);
