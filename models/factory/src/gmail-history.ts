// oxlint-disable max-classes-per-file -- ReadOnlyMailTransport and its typed errors belong to one adapter module.
import { Clock, Config, Context, Effect, Layer, Ref, Schema } from "effect";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";

import { InboxHistory, InboxHistoryError } from "./reconcile.ts";
import type { InboxObservation } from "./reconcile.ts";
import type { Prediction, TimeRange } from "./records.ts";
import { admitDedicatedPersonalSource } from "./source-provenance.ts";
import type { SourceProvenance } from "./source-provenance.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const EXPIRY_SKEW_MS = 30_000;
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_PAGE_SIZE = 200;

export type ArchiveActor = "human" | "automation" | "unknown";

export interface GmailHistoryLabelChange {
  readonly actor?: ArchiveActor;
  readonly at: number | null;
  readonly labelIds: readonly string[];
  readonly messageId: string;
  readonly threadId: string;
}

export interface GmailHistoryRecord {
  readonly id: string;
  readonly labelsAdded?: readonly GmailHistoryLabelChange[];
  readonly labelsRemoved?: readonly GmailHistoryLabelChange[];
}

export interface GmailHistoryPage {
  readonly history: readonly GmailHistoryRecord[];
  readonly historyId: string;
  readonly nextPageToken: string | null;
}

export interface GmailThreadMessage {
  readonly id: string;
  readonly internalDateMs: number;
  readonly labelIds: readonly string[];
  readonly threadId: string;
}

export interface GmailThreadMetadata {
  readonly id: string;
  readonly messages: readonly GmailThreadMessage[];
}

export interface GmailMessageState {
  readonly id: string;
  readonly internalDateMs: number;
  readonly labelIds: readonly string[];
  readonly threadId: string;
}

// oxlint-disable-next-line unicorn/throw-new-error -- TaggedError is a class factory, not a constructor.
export class MailTransportError extends Schema.TaggedError<MailTransportError>()(
  "MailTransportError",
  {
    code: Schema.Literals([
      "auth",
      "history-stale",
      "network",
      "parse",
      "write-forbidden",
    ]),
    message: Schema.String,
  }
) {}

// Strictly read-only mail transport: no write/modify/send/delete methods exist.
export interface ReadOnlyMailTransportShape {
  readonly getMessageMetadata: (
    messageId: string
  ) => Effect.Effect<GmailMessageState | null, MailTransportError>;
  readonly getProfile: () => Effect.Effect<
    { readonly historyId: string },
    MailTransportError
  >;
  readonly getThread: (
    threadId: string
  ) => Effect.Effect<GmailThreadMetadata | null, MailTransportError>;
  readonly listHistory: (params: {
    readonly maxResults?: number;
    readonly pageToken?: string;
    readonly startHistoryId: string;
  }) => Effect.Effect<GmailHistoryPage, MailTransportError>;
}

export class ReadOnlyMailTransport extends Context.Service<
  ReadOnlyMailTransport,
  ReadOnlyMailTransportShape
>()("homelab/model-factory/ReadOnlyMailTransport") {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodeJsonText = (bodyText: string) =>
  Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(bodyText);

const stringArray = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

const parseEpochMs = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return 0;
};

interface TokenCache {
  readonly expiresAt: number;
  readonly token: string;
}

const GMAIL_READ_PATH =
  /^\/(?:history|profile|(?:messages|threads)\/[A-Za-z0-9_-]+)$/u;
const GMAIL_MESSAGE_ACTIONS = new Set([
  "/messages/batchdelete",
  "/messages/batchmodify",
  "/messages/import",
  "/messages/insert",
  "/messages/send",
]);

// Match the raw path so URL normalization cannot hide traversal.
export const assertReadOnlyGmailRequest = (
  method: string,
  url: string
): Effect.Effect<void, MailTransportError> => {
  if (method !== "GET") {
    return Effect.fail(
      new MailTransportError({
        code: "write-forbidden",
        message: `Refusing non-GET mail request (${method})`,
      })
    );
  }
  if (!url.startsWith(`${GMAIL_API_BASE}/`)) {
    return Effect.fail(
      new MailTransportError({
        code: "write-forbidden",
        message: "Refusing request outside read-only Gmail REST base",
      })
    );
  }
  const [path = ""] = url.slice(GMAIL_API_BASE.length).split(/[?#]/u, 1);
  if (
    !GMAIL_READ_PATH.test(path) ||
    GMAIL_MESSAGE_ACTIONS.has(path.toLowerCase())
  ) {
    return Effect.fail(
      new MailTransportError({
        code: "write-forbidden",
        message:
          "Refusing Gmail request outside the read-only endpoint allowlist",
      })
    );
  }
  return Effect.void;
};

export const OAuthReadOnlyMailTransport = Layer.effect(
  ReadOnlyMailTransport,
  Effect.gen(function* buildOAuthReadOnlyTransport() {
    const clientId = yield* Config.String("GMAIL_CLIENT_ID");
    const clientSecret = yield* Config.String("GMAIL_CLIENT_SECRET");
    const refreshToken = yield* Config.String("GMAIL_REFRESH_TOKEN");
    const http = yield* HttpClient.HttpClient;
    const cache = yield* Ref.make<TokenCache | null>(null);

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
      const response = yield* http.execute(request).pipe(
        Effect.mapError(
          (error) =>
            new MailTransportError({
              code: "auth",
              message: `OAuth token request failed: ${String(error._tag)}`,
            })
        )
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* new MailTransportError({
          code: "auth",
          message: `OAuth token endpoint returned HTTP ${response.status}`,
        });
      }
      const bodyText = yield* response.text.pipe(
        Effect.mapError(
          () =>
            new MailTransportError({
              code: "parse",
              message: "OAuth token body read failed",
            })
        )
      );
      const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
        Effect.mapError(
          () =>
            new MailTransportError({
              code: "parse",
              message: "OAuth token response was not valid JSON",
            })
        )
      );
      if (!isRecord(parsed) || typeof parsed.access_token !== "string") {
        return yield* new MailTransportError({
          code: "auth",
          message: "OAuth token response missing access_token",
        });
      }
      const expiresIn =
        typeof parsed.expires_in === "number" ? parsed.expires_in : 3600;
      const next: TokenCache = {
        expiresAt: now + expiresIn * 1000 - EXPIRY_SKEW_MS,
        token: parsed.access_token,
      };
      yield* Ref.set(cache, next);
      return next.token;
    });

    const gmailGet = (
      url: string
    ): Effect.Effect<
      { readonly body: Record<string, unknown>; readonly status: number },
      MailTransportError
    > =>
      Effect.gen(function* callGmailGet() {
        yield* assertReadOnlyGmailRequest("GET", url);
        const token = yield* accessToken();
        const request = HttpClientRequest.make("GET")(url).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` })
        );
        const response = yield* http.execute(request).pipe(
          Effect.mapError(
            (error) =>
              new MailTransportError({
                code: "network",
                message: `Gmail read request failed: ${String(error._tag)}`,
              })
          )
        );
        const bodyText = yield* response.text.pipe(
          Effect.mapError(
            () =>
              new MailTransportError({
                code: "parse",
                message: "Gmail read body failed",
              })
          )
        );
        if (response.status === 404) {
          return { body: {}, status: 404 };
        }
        if (response.status < 200 || response.status >= 300) {
          return yield* new MailTransportError({
            code: "network",
            message: `Gmail read returned HTTP ${response.status}`,
          });
        }
        const parsed: unknown = yield* decodeJsonText(bodyText).pipe(
          Effect.mapError(
            () =>
              new MailTransportError({
                code: "parse",
                message: "Gmail response was not valid JSON",
              })
          )
        );
        if (!isRecord(parsed)) {
          return yield* new MailTransportError({
            code: "parse",
            message: "Gmail response was not a JSON object",
          });
        }
        return { body: parsed, status: response.status };
      });

    const parseLabelChanges = (
      raw: unknown
    ): readonly GmailHistoryLabelChange[] => {
      if (!Array.isArray(raw)) {
        return [];
      }
      const out: GmailHistoryLabelChange[] = [];
      for (const item of raw) {
        if (!isRecord(item) || !isRecord(item.message)) {
          continue;
        }
        const messageId =
          typeof item.message.id === "string" ? item.message.id : "";
        const threadId =
          typeof item.message.threadId === "string"
            ? item.message.threadId
            : "";
        if (messageId === "") {
          continue;
        }
        // Gmail users.history.list does not provide label-transition timestamps.
        // Never substitute message receipt time (internalDate) or fetch time.
        out.push({
          actor: "unknown",
          at: null,
          labelIds: stringArray(item.labelIds),
          messageId,
          threadId,
        });
      }
      return out;
    };

    return ReadOnlyMailTransport.of({
      getMessageMetadata: (messageId) =>
        Effect.gen(function* getMessageMetadata() {
          const url = `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?format=minimal`;
          const { body, status } = yield* gmailGet(url);
          if (status === 404) {
            return null;
          }
          const id = typeof body.id === "string" ? body.id : messageId;
          const threadId =
            typeof body.threadId === "string" ? body.threadId : "";
          return {
            id,
            internalDateMs: parseEpochMs(body.internalDate),
            labelIds: stringArray(body.labelIds),
            threadId,
          };
        }),
      getProfile: () =>
        Effect.gen(function* getProfile() {
          const { body } = yield* gmailGet(`${GMAIL_API_BASE}/profile`);
          const historyId =
            typeof body.historyId === "string" ? body.historyId : "";
          if (historyId === "") {
            return yield* new MailTransportError({
              code: "parse",
              message: "Gmail profile missing historyId",
            });
          }
          return { historyId };
        }),
      getThread: (threadId) =>
        Effect.gen(function* getThread() {
          const url = `${GMAIL_API_BASE}/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=Date`;
          const { body, status } = yield* gmailGet(url);
          if (status === 404) {
            return null;
          }
          const rawMessages = Array.isArray(body.messages) ? body.messages : [];
          const messages: GmailThreadMessage[] = [];
          for (const entry of rawMessages) {
            if (!isRecord(entry) || typeof entry.id !== "string") {
              continue;
            }
            messages.push({
              id: entry.id,
              internalDateMs: parseEpochMs(entry.internalDate),
              labelIds: stringArray(entry.labelIds),
              threadId:
                typeof entry.threadId === "string" ? entry.threadId : threadId,
            });
          }
          return { id: threadId, messages };
        }),
      listHistory: ({
        maxResults = DEFAULT_PAGE_SIZE,
        pageToken,
        startHistoryId,
      }) =>
        Effect.gen(function* listHistory() {
          const params = new URLSearchParams({
            maxResults: String(maxResults),
            startHistoryId,
          });
          if (pageToken !== undefined && pageToken !== "") {
            params.set("pageToken", pageToken);
          }
          const url = `${GMAIL_API_BASE}/history?${params.toString()}`;
          const { body, status } = yield* gmailGet(url);
          if (status === 404) {
            return yield* new MailTransportError({
              code: "history-stale",
              message: `Gmail historyId ${startHistoryId} expired or not found`,
            });
          }
          if (
            (body.history !== undefined && !Array.isArray(body.history)) ||
            (body.nextPageToken !== undefined &&
              typeof body.nextPageToken !== "string")
          ) {
            return yield* new MailTransportError({
              code: "parse",
              message: "Gmail history response has invalid pagination fields",
            });
          }
          const rawHistory = body.history ?? [];
          const history: GmailHistoryRecord[] = [];
          for (const entry of rawHistory) {
            if (!isRecord(entry) || typeof entry.id !== "string") {
              continue;
            }
            history.push({
              id: entry.id,
              labelsAdded: parseLabelChanges(entry.labelsAdded),
              labelsRemoved: parseLabelChanges(entry.labelsRemoved),
            });
          }
          const historyId =
            typeof body.historyId === "string"
              ? body.historyId
              : startHistoryId;
          const nextPageToken =
            typeof body.nextPageToken === "string" && body.nextPageToken !== ""
              ? body.nextPageToken
              : null;
          return { history, historyId, nextPageToken };
        }),
    });
  })
);

export interface HistoryCoverage {
  readonly coveredFrom: number;
  readonly coveredThrough: number;
  readonly hasGap?: boolean;
}

export interface GmailHistoryConfig {
  readonly coverage: HistoryCoverage;
  readonly initialStateByMessageId?: ReadonlyMap<
    string,
    { readonly inInbox: boolean; readonly isRead: boolean }
  >;
  readonly knownAutomationArchives?: ReadonlySet<string>;
  readonly maxPages?: number;
  readonly sourceProvenance?: SourceProvenance | null | undefined;
  readonly startHistoryId: string;
}

export interface DetailedInboxObservation {
  readonly automatedArchive: boolean;
  readonly latestHistoryId: string | null;
  readonly observation: InboxObservation | null;
  readonly reason:
    | "complete"
    | "coverage-gap"
    | "incomplete-pagination"
    | "missing-message"
    | "missing-thread"
    | "stale-history";
  readonly restoredToInbox: boolean;
  readonly threadId: string | null;
}

interface LoadedHistory {
  readonly latestHistoryId: string;
  readonly records: readonly GmailHistoryRecord[];
  readonly status: "complete" | "incomplete-pagination" | "stale-history";
}

const loadAllHistory = (
  transport: ReadOnlyMailTransportShape,
  startHistoryId: string,
  maxPages: number
): Effect.Effect<LoadedHistory, InboxHistoryError> =>
  Effect.gen(function* loadPages() {
    const records: GmailHistoryRecord[] = [];
    let pageToken: string | undefined;
    let latestHistoryId = startHistoryId;
    const seenTokens = new Set<string>();

    for (let page = 0; page < maxPages; page += 1) {
      const fetched = yield* Effect.result(
        transport.listHistory({
          ...(pageToken === undefined ? {} : { pageToken }),
          startHistoryId,
        })
      );
      if (fetched._tag === "Failure") {
        if (fetched.failure.code === "history-stale") {
          return {
            latestHistoryId,
            records: [],
            status: "stale-history" as const,
          };
        }
        return yield* new InboxHistoryError({
          message: fetched.failure.message,
        });
      }
      records.push(...fetched.success.history);
      latestHistoryId = fetched.success.historyId;
      if (fetched.success.nextPageToken === null) {
        return {
          latestHistoryId,
          records,
          status: "complete" as const,
        };
      }
      if (seenTokens.has(fetched.success.nextPageToken)) {
        return {
          latestHistoryId,
          records,
          status: "incomplete-pagination" as const,
        };
      }
      seenTokens.add(fetched.success.nextPageToken);
      pageToken = fetched.success.nextPageToken;
    }

    // Reached maxPages while nextPageToken was still non-null: incomplete!
    return {
      latestHistoryId,
      records,
      status: "incomplete-pagination" as const,
    };
  });

const coverageSpansWindow = (
  coverage: HistoryCoverage,
  window: TimeRange
): boolean =>
  coverage.hasGap !== true &&
  coverage.coveredFrom <= window.from &&
  coverage.coveredThrough >= window.through;

export const makeGmailInboxHistory = (config: GmailHistoryConfig) =>
  Effect.gen(function* buildGmailInboxHistory() {
    // Establish dedicated personal-only source provenance BEFORE any transport
    // enumeration or Gmail API fetch (#993).
    yield* admitDedicatedPersonalSource(config.sourceProvenance);
    const transport = yield* ReadOnlyMailTransport;
    const maxPages = config.maxPages ?? DEFAULT_MAX_PAGES;
    const automationArchives =
      config.knownAutomationArchives ?? new Set<string>();
    const initialStates = config.initialStateByMessageId ?? new Map();
    const cachedHistory = yield* Ref.make<LoadedHistory | null>(null);
    const cachedThreads = yield* Ref.make(
      new Map<string, GmailThreadMetadata | null>()
    );
    const cachedMessages = yield* Ref.make(
      new Map<string, GmailMessageState | null>()
    );

    const getHistory = Effect.gen(function* getHistory() {
      const existing = yield* Ref.get(cachedHistory);
      if (existing !== null) {
        return existing;
      }
      const loaded = yield* loadAllHistory(
        transport,
        config.startHistoryId,
        maxPages
      );
      yield* Ref.set(cachedHistory, loaded);
      return loaded;
    });

    const getMessage = (messageId: string) =>
      Effect.gen(function* fetchMessage() {
        const map = yield* Ref.get(cachedMessages);
        if (map.has(messageId)) {
          return map.get(messageId) ?? null;
        }
        const fetched = yield* transport
          .getMessageMetadata(messageId)
          .pipe(
            Effect.mapError(
              (error) => new InboxHistoryError({ message: error.message })
            )
          );
        yield* Ref.update(cachedMessages, (prev) =>
          new Map(prev).set(messageId, fetched)
        );
        return fetched;
      });

    const getThread = (threadId: string) =>
      Effect.gen(function* fetchThread() {
        const map = yield* Ref.get(cachedThreads);
        if (map.has(threadId)) {
          return map.get(threadId) ?? null;
        }
        const fetched = yield* transport
          .getThread(threadId)
          .pipe(
            Effect.mapError(
              (error) => new InboxHistoryError({ message: error.message })
            )
          );
        yield* Ref.update(cachedThreads, (prev) =>
          new Map(prev).set(threadId, fetched)
        );
        return fetched;
      });

    const emptyDetailed = (
      reason: DetailedInboxObservation["reason"],
      latestHistoryId: string | null
    ): DetailedInboxObservation => ({
      automatedArchive: false,
      latestHistoryId,
      observation: null,
      reason,
      restoredToInbox: false,
      threadId: null,
    });

    const collectReplyEvents = (
      messageId: string,
      window: TimeRange,
      thread: GmailThreadMetadata | null,
      pushEvent: (event: InboxObservation["events"][number]) => void
    ) => {
      if (thread === null) {
        return;
      }
      const seenSentIds = new Set<string>();
      for (const msg of thread.messages) {
        if (seenSentIds.has(msg.id)) {
          continue;
        }
        seenSentIds.add(msg.id);
        if (
          msg.id !== messageId &&
          msg.labelIds.includes("SENT") &&
          msg.internalDateMs > window.from &&
          msg.internalDateMs <= window.through
        ) {
          pushEvent({ at: msg.internalDateMs, kind: "reply" });
        }
      }
    };

    const collectRemovedEvents = (
      messageId: string,
      window: TimeRange,
      changes: readonly GmailHistoryLabelChange[],
      pushEvent: (event: InboxObservation["events"][number]) => void
    ) => {
      let sawArchive = false;
      let automatedArchive = false;
      let unprovableTiming = false;
      for (const removed of changes) {
        if (removed.messageId !== messageId) {
          continue;
        }
        if (removed.at === null) {
          unprovableTiming = true;
          continue;
        }
        if (removed.at <= window.from || removed.at > window.through) {
          continue;
        }
        if (removed.labelIds.includes("INBOX")) {
          const actor: ArchiveActor = automationArchives.has(messageId)
            ? "automation"
            : (removed.actor ?? "unknown");
          automatedArchive ||= actor === "automation";
          sawArchive = true;
          pushEvent({ actor, at: removed.at, kind: "archive" });
        }
        if (removed.labelIds.includes("UNREAD")) {
          pushEvent({ at: removed.at, kind: "read" });
        }
      }
      return { automatedArchive, sawArchive, unprovableTiming };
    };

    const collectAddedEvents = (
      messageId: string,
      window: TimeRange,
      changes: readonly GmailHistoryLabelChange[],
      sawArchive: boolean,
      pushEvent: (event: InboxObservation["events"][number]) => void
    ) => {
      let restoredToInbox = false;
      let unprovableTiming = false;
      for (const added of changes) {
        if (added.messageId !== messageId) {
          continue;
        }
        if (added.at === null) {
          unprovableTiming = true;
          continue;
        }
        if (added.at <= window.from || added.at > window.through) {
          continue;
        }
        if (added.labelIds.includes("INBOX")) {
          restoredToInbox ||= sawArchive || automationArchives.has(messageId);
          pushEvent({ at: added.at, kind: "restore-inbox" });
        }
        if (added.labelIds.includes("UNREAD")) {
          pushEvent({ at: added.at, kind: "unread" });
        }
      }
      return { restoredToInbox, unprovableTiming };
    };

    const reconstructEvents = (
      messageId: string,
      window: TimeRange,
      thread: GmailThreadMetadata | null,
      records: readonly GmailHistoryRecord[]
    ) => {
      const events: InboxObservation["events"][number][] = [];
      const seenEventKeys = new Set<string>();
      const pushEvent = (event: InboxObservation["events"][number]) => {
        const key = JSON.stringify(event);
        if (!seenEventKeys.has(key)) {
          seenEventKeys.add(key);
          events.push(event);
        }
      };

      collectReplyEvents(messageId, window, thread, pushEvent);

      let sawArchive = false;
      let automatedArchive = false;
      let restoredToInbox = false;
      let unprovableTiming = false;

      for (const record of records) {
        const removed = collectRemovedEvents(
          messageId,
          window,
          record.labelsRemoved ?? [],
          pushEvent
        );
        automatedArchive ||= removed.automatedArchive;
        sawArchive ||= removed.sawArchive;
        unprovableTiming ||= removed.unprovableTiming;
        const added = collectAddedEvents(
          messageId,
          window,
          record.labelsAdded ?? [],
          sawArchive,
          pushEvent
        );
        restoredToInbox ||= added.restoredToInbox;
        unprovableTiming ||= added.unprovableTiming;
      }

      return { automatedArchive, events, restoredToInbox, unprovableTiming };
    };

    const observeDetailed = (
      prediction: Prediction,
      window: TimeRange
    ): Effect.Effect<DetailedInboxObservation, InboxHistoryError> =>
      Effect.gen(function* observeOne() {
        if (!coverageSpansWindow(config.coverage, window)) {
          return emptyDetailed("coverage-gap", null);
        }

        const loaded = yield* getHistory;
        if (loaded.status !== "complete") {
          return emptyDetailed(loaded.status, loaded.latestHistoryId);
        }

        const message = yield* getMessage(prediction.messageId);
        if (message === null) {
          return emptyDetailed("missing-message", loaded.latestHistoryId);
        }

        const threadId = message.threadId === "" ? null : message.threadId;
        const thread = threadId === null ? null : yield* getThread(threadId);
        if (threadId !== null && thread === null) {
          return {
            ...emptyDetailed("missing-thread", loaded.latestHistoryId),
            threadId,
          };
        }
        const { automatedArchive, events, restoredToInbox, unprovableTiming } =
          reconstructEvents(
            prediction.messageId,
            window,
            thread,
            loaded.records
          );

        if (unprovableTiming && !events.some((e) => e.kind === "reply")) {
          return emptyDetailed("coverage-gap", loaded.latestHistoryId);
        }

        const knownInitial = initialStates.get(prediction.messageId);
        const observation: InboxObservation = {
          asOf: window.through,
          events: events.toSorted((a, b) => a.at - b.at),
          initialInInbox: knownInitial?.inInbox ?? true,
          initialRead: knownInitial?.isRead ?? false,
        };

        return {
          automatedArchive,
          latestHistoryId: loaded.latestHistoryId,
          observation,
          reason: "complete" as const,
          restoredToInbox,
          threadId,
        };
      });

    const service = InboxHistory.of({
      observe: (prediction, window) =>
        observeDetailed(prediction, window).pipe(
          Effect.map(({ observation }) => observation)
        ),
    });

    return {
      latestHistoryId: () =>
        Ref.get(cachedHistory).pipe(
          Effect.map((loaded) =>
            loaded?.status === "complete" ? loaded.latestHistoryId : null
          )
        ),
      observeDetailed,
      service,
    };
  });

export const GmailInboxHistoryLive = (config: GmailHistoryConfig) =>
  Layer.effect(
    InboxHistory,
    makeGmailInboxHistory(config).pipe(Effect.map(({ service }) => service))
  );
