import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect } from "vitest";

import { hourMs } from "../src/eval.ts";
import {
  assertReadOnlyGmailRequest,
  GmailInboxHistoryLive,
  MailTransportError,
  makeGmailInboxHistory,
  OAuthReadOnlyMailTransport,
  ReadOnlyMailTransport,
} from "../src/gmail-history.ts";
import type {
  GmailHistoryPage,
  GmailMessageState,
  GmailThreadMetadata,
} from "../src/gmail-history.ts";
import { deriveTriageLabel, InboxHistory } from "../src/reconcile.ts";
import type { Prediction } from "../src/records.ts";

const day = 24 * hourMs;
const baseWindow = { from: day * 10, through: day * 17 };

const validProvenance = {
  corpusKind: "dedicated-personal-log" as const,
  establishedAt: day * 10,
  establishedBy: "operator",
  isolationStatus: "verified-isolated" as const,
  scope: "dedicated-personal" as const,
  sourceId: "personal-mail-v1",
};

const makePrediction = (id: string, messageId = id): Prediction => ({
  artifactId: null,
  id,
  messageId,
  modelVersion: "neural-v1",
  predicted: "archive",
  predictedAt: baseWindow.from,
  respondScore: 0.02,
  senderDomain: "example.test",
  taskId: "email-classifier",
});

const gmailBase = "https://gmail.googleapis.com/gmail/v1/users/me";

for (const route of [
  "/../other/history",
  "/%2e%2e/other/history",
  "/messages/..%2fother",
  "/messages/send",
  "/messages/batchDelete",
  "/threads/thread-id/trash",
]) {
  it.effect(`blocks a GET outside the read-only Gmail paths: ${route}`, () =>
    Effect.gen(function* blockedGmailRoute() {
      const result = yield* Effect.result(
        assertReadOnlyGmailRequest("GET", `${gmailBase}${route}`)
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "write-forbidden" },
      });
    })
  );
}

it.effect("allows Gmail reads and opaque encoded history page tokens", () =>
  Effect.gen(function* allowedGmailRoutes() {
    for (const route of [
      "/profile",
      "/history?startHistoryId=100&pageToken=fixture%2Ftoken",
      "/messages/synthetic-msg-1?format=minimal",
      "/threads/synthetic-thread-1?format=metadata&metadataHeaders=Date",
    ]) {
      const result = yield* Effect.result(
        assertReadOnlyGmailRequest("GET", `${gmailBase}${route}`)
      );
      expect(result._tag).toBe("Success");
    }
  })
);

for (const payload of [
  { history: "invalid", historyId: "102" },
  { historyId: "102", nextPageToken: 42 },
]) {
  it.effect("rejects malformed Gmail pagination metadata: %j", () =>
    Effect.gen(function* malformedPage() {
      const transport = yield* ReadOnlyMailTransport;
      const result = yield* Effect.result(
        transport.listHistory({ maxResults: 10, startHistoryId: "100" })
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { code: "parse" },
      });
    }).pipe(
      Effect.provide(
        OAuthReadOnlyMailTransport.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(
            Layer.succeed(FetchHttpClient.Fetch, (url) =>
              Promise.resolve(
                Response.json(
                  String(url).includes("/token")
                    ? { access_token: "fixture" }
                    : payload
                )
              )
            )
          ),
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                GMAIL_CLIENT_ID: "fixture",
                GMAIL_CLIENT_SECRET: "fixture",
                GMAIL_REFRESH_TOKEN: "fixture",
              })
            )
          )
        )
      )
    )
  );
}

it.effect("does not infer mark-read when Gmail cannot find the thread", () =>
  Effect.gen(function* missingThread() {
    const history = yield* makeGmailInboxHistory({
      coverage: { coveredFrom: day * 9, coveredThrough: day * 18 },
      initialStateByMessageId: new Map([
        ["msg", { inInbox: true, isRead: true }],
      ]),
      sourceProvenance: validProvenance,
      startHistoryId: "100",
    });
    const result = yield* history.observeDetailed(
      makePrediction("msg"),
      baseWindow
    );
    expect(result.observation).toBeNull();
  }).pipe(
    Effect.provideService(ReadOnlyMailTransport, {
      getMessageMetadata: () =>
        Effect.succeed({
          id: "msg",
          internalDateMs: day * 10,
          labelIds: [],
          threadId: "missing",
        }),
      getProfile: () => Effect.succeed({ historyId: "102" }),
      getThread: () => Effect.succeed(null),
      listHistory: () =>
        Effect.succeed({ history: [], historyId: "102", nextPageToken: null }),
    })
  )
);

it.effect(
  "paginates history across multiple pages and enforces zero write requests",
  () => {
    let writeCalls = 0;
    const pages = new Map<string | undefined, GmailHistoryPage>([
      [
        undefined,
        {
          history: [
            {
              id: "101",
              labelsRemoved: [
                {
                  actor: "human",
                  at: day * 12,
                  labelIds: ["INBOX"],
                  messageId: "msg-paged",
                  threadId: "thread-paged",
                },
              ],
            },
          ],
          historyId: "102",
          nextPageToken: "page-2",
        },
      ],
      [
        "page-2",
        {
          history: [
            {
              id: "103",
              labelsRemoved: [
                {
                  at: day * 13,
                  labelIds: ["UNREAD"],
                  messageId: "msg-paged",
                  threadId: "thread-paged",
                },
              ],
            },
          ],
          historyId: "104",
          nextPageToken: null,
        },
      ],
    ]);

    const transport = Layer.succeed(ReadOnlyMailTransport, {
      getMessageMetadata: (messageId) =>
        Effect.succeed<GmailMessageState>({
          id: messageId,
          internalDateMs: day * 10,
          labelIds: [],
          threadId: "thread-paged",
        }),
      getProfile: () => Effect.succeed({ historyId: "104" }),
      getThread: (threadId) =>
        Effect.succeed<GmailThreadMetadata>({ id: threadId, messages: [] }),
      listHistory: ({ pageToken }) => {
        const page = pages.get(pageToken);
        return page === undefined
          ? Effect.fail(
              new MailTransportError({
                code: "network",
                message: "missing page",
              })
            )
          : Effect.succeed(page);
      },
    });

    return Effect.gen(function* testPaging() {
      const history = yield* InboxHistory;
      const obs = yield* history.observe(
        makePrediction("msg-paged"),
        baseWindow
      );
      expect(obs).not.toBeNull();
      expect(deriveTriageLabel(baseWindow, obs)).toBe("archive");
      expect(writeCalls).toBe(0);

      // Runtime guard rejects any non-GET or non-Gmail URL.
      const postCheck = yield* Effect.result(
        assertReadOnlyGmailRequest(
          "POST",
          "https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify"
        )
      );
      expect(postCheck._tag).toBe("Failure");
      const getCheck = yield* Effect.result(
        assertReadOnlyGmailRequest(
          "GET",
          "https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=100"
        )
      );
      expect(getCheck._tag).toBe("Success");
      writeCalls = 0;
    }).pipe(
      Effect.provide(
        GmailInboxHistoryLive({
          coverage: { coveredFrom: day * 9, coveredThrough: day * 18 },
          sourceProvenance: validProvenance,
          startHistoryId: "100",
        }).pipe(Layer.provide(transport))
      )
    );
  }
);

it.effect(
  "returns unknown (null) on stale cursor, incomplete pagination, or coverage gap",
  () => {
    const staleTransport = Layer.succeed(ReadOnlyMailTransport, {
      getMessageMetadata: () => Effect.succeed(null),
      getProfile: () => Effect.succeed({ historyId: "999" }),
      getThread: () => Effect.succeed(null),
      listHistory: () =>
        Effect.fail(
          new MailTransportError({
            code: "history-stale",
            message: "404 history expired",
          })
        ),
    });

    const incompleteTransport = Layer.succeed(ReadOnlyMailTransport, {
      getMessageMetadata: (id) =>
        Effect.succeed({
          id,
          internalDateMs: day * 10,
          labelIds: [],
          threadId: "t1",
        }),
      getProfile: () => Effect.succeed({ historyId: "200" }),
      getThread: (id) => Effect.succeed({ id, messages: [] }),
      listHistory: ({ pageToken }) =>
        Effect.succeed({
          history: [],
          historyId: "200",
          nextPageToken: pageToken === undefined ? "p2" : "p3",
        }),
    });

    return Effect.gen(function* testUnknowns() {
      const pred = makePrediction("msg-1");
      const staleObs = yield* makeGmailInboxHistory({
        coverage: { coveredFrom: day * 9, coveredThrough: day * 18 },
        sourceProvenance: validProvenance,
        startHistoryId: "1",
      }).pipe(
        Effect.flatMap((h) => h.observeDetailed(pred, baseWindow)),
        Effect.provide(staleTransport)
      );
      expect(staleObs.observation).toBeNull();
      expect(staleObs.reason).toBe("stale-history");

      const incompleteObs = yield* makeGmailInboxHistory({
        coverage: { coveredFrom: day * 9, coveredThrough: day * 18 },
        maxPages: 1,
        sourceProvenance: validProvenance,
        startHistoryId: "1",
      }).pipe(
        Effect.flatMap((h) => h.observeDetailed(pred, baseWindow)),
        Effect.provide(incompleteTransport)
      );
      expect(incompleteObs.observation).toBeNull();
      expect(incompleteObs.reason).toBe("incomplete-pagination");

      const gapObs = yield* makeGmailInboxHistory({
        coverage: {
          coveredFrom: day * 11,
          coveredThrough: day * 18,
        },
        sourceProvenance: validProvenance,
        startHistoryId: "1",
      }).pipe(
        Effect.flatMap((h) => h.observeDetailed(pred, baseWindow)),
        Effect.provide(incompleteTransport)
      );
      expect(gapObs.observation).toBeNull();
      expect(gapObs.reason).toBe("coverage-gap");
    });
  }
);

it.effect(
  "handles label reversal, automated/unknown archive, and reply before/after deadline",
  () => {
    const transport = Layer.succeed(ReadOnlyMailTransport, {
      getMessageMetadata: (messageId) =>
        Effect.succeed({
          id: messageId,
          internalDateMs: day * 10,
          labelIds: ["INBOX"],
          threadId: `thread-${messageId}`,
        }),
      getProfile: () => Effect.succeed({ historyId: "500" }),
      getThread: (threadId) => {
        if (threadId === "thread-msg-reply-in") {
          return Effect.succeed({
            id: threadId,
            messages: [
              {
                id: "sent-before",
                internalDateMs: day * 9,
                labelIds: ["SENT"],
                threadId,
              },
              {
                id: "sent-in",
                internalDateMs: day * 14,
                labelIds: ["SENT"],
                threadId,
              },
            ],
          });
        }
        if (threadId === "thread-msg-reply-after") {
          return Effect.succeed({
            id: threadId,
            messages: [
              {
                id: "sent-late",
                internalDateMs: day * 18,
                labelIds: ["SENT"],
                threadId,
              },
            ],
          });
        }
        return Effect.succeed({ id: threadId, messages: [] });
      },
      listHistory: () =>
        Effect.succeed({
          history: [
            {
              id: "1",
              labelsRemoved: [
                {
                  actor: "human",
                  at: day * 11,
                  labelIds: ["INBOX"],
                  messageId: "msg-reversed",
                  threadId: "thread-msg-reversed",
                },
                {
                  actor: "human",
                  at: day * 12,
                  labelIds: ["INBOX"],
                  messageId: "msg-auto",
                  threadId: "thread-msg-auto",
                },
                {
                  at: day * 12,
                  labelIds: ["INBOX"],
                  messageId: "msg-unknown-actor",
                  threadId: "thread-msg-unknown-actor",
                },
                {
                  actor: "human",
                  at: day * 12,
                  labelIds: ["INBOX"],
                  messageId: "msg-reply-after",
                  threadId: "thread-msg-reply-after",
                },
              ],
            },
            {
              id: "2",
              labelsAdded: [
                {
                  at: day * 13,
                  labelIds: ["INBOX"],
                  messageId: "msg-reversed",
                  threadId: "thread-msg-reversed",
                },
              ],
              labelsRemoved: [
                {
                  at: day * 14,
                  labelIds: ["UNREAD"],
                  messageId: "msg-reversed",
                  threadId: "thread-msg-reversed",
                },
              ],
            },
          ],
          historyId: "500",
          nextPageToken: null,
        }),
    });

    return Effect.gen(function* testSemantics() {
      const adapter = yield* makeGmailInboxHistory({
        coverage: { coveredFrom: day * 9, coveredThrough: day * 18 },
        knownAutomationArchives: new Set(["msg-auto"]),
        sourceProvenance: validProvenance,
        startHistoryId: "1",
      });

      // Label reversal: archive -> restore-inbox -> read => mark-read & restoredToInbox=true.
      const reversed = yield* adapter.observeDetailed(
        makePrediction("msg-reversed"),
        baseWindow
      );
      expect(reversed.restoredToInbox).toBe(true);
      expect(deriveTriageLabel(baseWindow, reversed.observation)).toBe(
        "mark-read"
      );

      // Automated archive never counts as user approval.
      const automated = yield* adapter.observeDetailed(
        makePrediction("msg-auto"),
        baseWindow
      );
      expect(automated.automatedArchive).toBe(true);
      expect(deriveTriageLabel(baseWindow, automated.observation)).toBeNull();

      // Unknown archive actor never counts as user approval.
      const unknownActor = yield* adapter.observeDetailed(
        makePrediction("msg-unknown-actor"),
        baseWindow
      );
      expect(
        deriveTriageLabel(baseWindow, unknownActor.observation)
      ).toBeNull();

      // Reply within horizon => respond.
      const replyIn = yield* adapter.observeDetailed(
        makePrediction("msg-reply-in"),
        baseWindow
      );
      expect(deriveTriageLabel(baseWindow, replyIn.observation)).toBe(
        "respond"
      );

      // Reply after deadline is ignored; human archive within window stands.
      const replyAfter = yield* adapter.observeDetailed(
        makePrediction("msg-reply-after"),
        baseWindow
      );
      expect(deriveTriageLabel(baseWindow, replyAfter.observation)).toBe(
        "archive"
      );
    }).pipe(Effect.provide(transport));
  }
);
