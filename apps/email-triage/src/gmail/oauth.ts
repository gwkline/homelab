// OAuth transport: the in-cluster target. Exchanges a Gmail OAuth
// refresh token for an access token against oauth2.googleapis.com,
// caches it until expiry, and then speaks Gmail REST at
// gmail.googleapis.com/gmail/v1/users/me/messages directly through the
// repo's @effect/platform HttpClient — no new dependencies, no
// elicitation pause (the same verify-by-readback step still runs in the
// pipeline). Credentials come from GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET
// and GMAIL_REFRESH_TOKEN; none is ever logged.
import { createHash } from "node:crypto";

import { Clock, Config, Effect, Layer, Ref, Schema } from "effect";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import type { GmailMessage, TriageError } from "../domain.ts";
import { gmailFailure } from "../domain.ts";
import { GmailTransport } from "./transport.ts";
import type { GmailTransportService, LabelsReadback } from "./transport.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
// Refresh a little before the reported expiry so a cached token never
// answers a request already past it.
const EXPIRY_SKEW_MILLIS = 30_000;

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
    const bodyText =
      response.status >= 200 && response.status < 300
        ? yield* response.text.pipe(
            Effect.mapError(() => failure("gmail: response body read failed"))
          )
        : "";
    return { bodyText, status: response.status };
  }).pipe(
    Effect.timeout("20 seconds"),
    Effect.mapError((error) =>
      error._tag === "TimeoutError" ? failure("gmail request timed out") : error
    )
  );

// Keep provider bodies out of errors, including authentication failures.
const gmailRest = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest
): Effect.Effect<Record<string, unknown>, TriageError> =>
  Effect.gen(function* callRest() {
    const { bodyText, status } = yield* execute(http, request);
    if (status < 200 || status >= 300) {
      return yield* gmailFailure(`gmail answered ${status}`, {
        auth: status === 401 || status === 403,
        status,
      });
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
    const clientId = yield* Config.String("GMAIL_CLIENT_ID").pipe(
      Config.withDefault("")
    );
    const clientSecret = yield* Config.String("GMAIL_CLIENT_SECRET").pipe(
      Config.withDefault("")
    );
    const refreshToken = yield* Config.String("GMAIL_REFRESH_TOKEN").pipe(
      Config.withDefault("")
    );
    const personalAccount = yield* Config.String(
      "TRIAGE_PERSONAL_ACCOUNT"
    ).pipe(Config.withDefault(""));
    const approvedConnection = yield* Config.String(
      "TRIAGE_PERSONAL_CONNECTION_SHA256"
    ).pipe(Config.withDefault(""));
    const evaluationApproved = yield* Config.String(
      "TRIAGE_PERSONAL_EVALUATION"
    ).pipe(Config.withDefault(""));
    const writeApproved = yield* Config.String("TRIAGE_PERSONAL_WRITES").pipe(
      Config.withDefault("")
    );
    const http = yield* HttpClient.HttpClient;

    const cache = yield* Ref.make<TokenCache | null>(null);
    const verified = yield* Ref.make<
      Parameters<GmailTransportService["verify"]>[0] | null
    >(null);
    const connection = createHash("sha256")
      .update(clientId)
      .update("\0")
      .update(refreshToken)
      .digest("hex");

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
        return yield* gmailFailure(`oauth token endpoint answered ${status}`, {
          auth: status === 400 || status === 401 || status === 403,
        });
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

    const listUrl = (limit: number, pageToken: string | null): string => {
      const params = new URLSearchParams({
        maxResults: String(limit),
        q: "is:unread in:inbox",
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
      return `${MESSAGES_URL}/${encodeURIComponent(id)}?${params.toString()}`;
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
        const sender = header(message, "from");
        if (
          message.id !== id ||
          sender.trim() === "" ||
          !Array.isArray(message.labelIds) ||
          !message.labelIds.every(
            (label): label is string => typeof label === "string"
          )
        ) {
          return yield* failure("gmail returned invalid metadata");
        }
        return {
          from: sender,
          id,
          labelIds: message.labelIds,
          snippet: typeof message.snippet === "string" ? message.snippet : "",
          subject: header(message, "subject"),
        };
      });

    const service: GmailTransportService = {
      // batchModify removing exactly ["INBOX"]; UNREAD is never touched.
      // No pause in this transport.
      batchModify: (ids) =>
        Effect.gen(function* oauthBatchModify() {
          if (
            (yield* Ref.get(verified)) !== "write" ||
            writeApproved !== "yes" ||
            ids.length > 50
          ) {
            return yield* failure("gmail write not approved");
          }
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
          const { status } = yield* execute(http, request);
          if (status < 200 || status >= 300) {
            return yield* gmailFailure(`batchModify answered ${status}`, {
              auth: status === 401 || status === 403,
            });
          }
        }),
      canWrite: writeApproved === "yes",
      labelsFor: (ids) =>
        Effect.gen(function* oauthLabelsFor() {
          if (!(yield* Ref.get(verified))) {
            return yield* failure("gmail scope not verified");
          }
          const out: LabelsReadback[] = [];
          for (const id of ids) {
            const request = yield* authorized(
              "GET",
              `${MESSAGES_URL}/${encodeURIComponent(id)}?format=minimal&fields=id%2ClabelIds`
            );
            const row = yield* gmailRest(http, request).pipe(
              Effect.catchIf(
                (error) => error.status === 404,
                () => Effect.succeed(null)
              )
            );
            if (row === null) {
              out.push({ id, labels: null });
              continue;
            }
            if (
              row.id !== id ||
              !Array.isArray(row.labelIds) ||
              !row.labelIds.every(
                (label): label is string => typeof label === "string"
              )
            ) {
              return yield* failure("gmail returned invalid labels");
            }
            out.push({ id, labels: row.labelIds });
          }
          return out;
        }),

      listPage: (cursor, limit) =>
        Effect.gen(function* oauthListPage() {
          if (!(yield* Ref.get(verified))) {
            return yield* failure("gmail scope not verified");
          }
          const ids: string[] = [];
          const request = yield* authorized("GET", listUrl(limit, cursor));
          const page = yield* gmailRest(http, request);
          if (
            (page.messages !== undefined && !Array.isArray(page.messages)) ||
            (page.nextPageToken !== undefined &&
              typeof page.nextPageToken !== "string")
          ) {
            return yield* failure("gmail returned invalid page");
          }
          for (const message of page.messages ?? []) {
            if (
              !isRecord(message) ||
              typeof message.id !== "string" ||
              message.id === ""
            ) {
              return yield* failure("gmail returned invalid message id");
            }
            ids.push(message.id);
          }
          return {
            ids,
            next:
              typeof page.nextPageToken === "string"
                ? page.nextPageToken
                : null,
          };
        }),
      metadata: (ids) =>
        Effect.gen(function* oauthMetadata() {
          if (!(yield* Ref.get(verified))) {
            return yield* failure("gmail scope not verified");
          }
          const out: GmailMessage[] = [];
          for (const id of ids) {
            out.push(yield* readMessage(id));
          }
          return out;
        }),
      verify: (purpose) =>
        Effect.gen(function* verifyOAuthScope() {
          yield* Ref.set(verified, null);
          if (
            !personalAccount ||
            approvedConnection !== connection ||
            !clientId ||
            !clientSecret ||
            !refreshToken ||
            (purpose === "evaluation" && evaluationApproved !== "yes") ||
            (purpose === "write" && writeApproved !== "yes")
          ) {
            return null;
          }
          const request = yield* authorized(
            "GET",
            `${PROFILE_URL}?fields=emailAddress`
          );
          const profile = yield* gmailRest(http, request);
          if (profile.emailAddress !== personalAccount) {
            return null;
          }
          yield* Ref.set(verified, purpose);
          return createHash("sha256")
            .update(connection)
            .update("\0")
            .update(personalAccount)
            .digest("hex");
        }),
    };

    return service;
  })
);
