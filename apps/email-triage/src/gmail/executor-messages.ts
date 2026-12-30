import { Context, Effect, Layer, Schema } from "effect";

import { gmailFailure } from "../domain.ts";
import type { GmailMessage } from "../domain.ts";
import { executorMailbox } from "./executor.ts";

const identifier = Schema.NonEmptyString;
const identity = Schema.Struct({ id: identifier, threadId: identifier });
const labels = Schema.Struct({
  ...identity.fields,
  labelIds: Schema.Array(identifier),
});
const page = Schema.Struct({
  messages: Schema.optionalKey(Schema.Array(identity)),
  nextPageToken: Schema.optionalKey(identifier),
  resultSizeEstimate: Schema.optionalKey(Schema.Int),
});
const metadata = Schema.Struct({
  ...labels.fields,
  payload: Schema.Struct({
    headers: Schema.Array(
      Schema.Struct({ name: Schema.String, value: Schema.String })
    ),
  }),
  snippet: Schema.optionalKey(Schema.String),
});
const profile = Schema.Struct({ emailAddress: identifier });

export type MessageIdentity = typeof identity.Type;
export type MessageLabels = typeof labels.Type;
export type MessageMetadata = GmailMessage &
  MessageLabels & { readonly snippetPresent: boolean };

const decode = <S extends Schema.Decoder<unknown>>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => gmailFailure("invalid Executor Gmail response"))
  );

const methods = {
  get: "gmailUsersMessagesGet",
  list: "gmailUsersMessagesList",
  modify: "gmailUsersMessagesBatchModify",
  profile: "gmailUsersGetProfile",
} as const;
type Method = keyof typeof methods;

const projection = {
  get: `(r && { id: r.id, threadId: r.threadId, labelIds: r.labelIds,
      snippet: r.snippet, payload: r.payload && { headers: r.payload.headers } })`,
  list: `(r && { messages: Array.isArray(r.messages) ? r.messages.map(m => m && ({
      id: m.id, threadId: m.threadId })) : r.messages, nextPageToken: r.nextPageToken,
      resultSizeEstimate: r.resultSizeEstimate })`,
  modify: "null",
  profile: "(r && { emailAddress: r.emailAddress })",
} as const;

const sandbox = (body: string) =>
  `const errorCode = (value) => {
    if (typeof value === "number") return value;
    const normalized = typeof value === "string" ? value.replaceAll("_", "").toLowerCase() : null;
    return ["accountnotconnected", "authenticationrequired", "connectionnotauthorized",
      "forbidden", "invalidgrant", "unauthenticated", "unauthorized"].includes(normalized)
      ? normalized : undefined;
  };
  const emitError = (error) =>
    console.log(JSON.stringify({ error: {
      code: errorCode(error?.code), kind: errorCode(error?.kind),
      status: errorCode(error?.status ?? error?.response?.status),
    } }));
  try {
    ${body}
  } catch (error) {
    emitError(error);
  }`;

const command = (
  method: Method,
  accountId: string,
  input: object,
  minimal = false
) =>
  sandbox(`
    const r = await tools.gmail.api.users.${methods[method]}(${JSON.stringify({ accountId, input })});
    if (r && typeof r === "object" && "error" in r) {
      emitError(r.error);
    } else {
      console.log(JSON.stringify({ value: ${minimal ? "(r && { id: r.id, threadId: r.threadId, labelIds: r.labelIds })" : projection[method]} }));
    }
  `);

const labelQuery = { fields: "id,threadId,labelIds", format: "minimal" };

const checkLabelsCode = (
  accountId: string,
  expected: readonly MessageLabels[]
) =>
  sandbox(`
    const expected = ${JSON.stringify(expected.map(({ id, labelIds, threadId }) => ({ id, labelIds, threadId })))};
    const results = await Promise.all(expected.map(async ({ id, labelIds, threadId }) => {
      const r = await tools.gmail.api.users.gmailUsersMessagesGet({
        accountId: ${JSON.stringify(accountId)},
        input: { path: { userId: "me", id }, query: ${JSON.stringify(labelQuery)} },
      });
      if (r && typeof r === "object" && "error" in r) throw r.error;
      if (!r || typeof r.id !== "string" || !r.id ||
          typeof r.threadId !== "string" || !r.threadId ||
          !Array.isArray(r.labelIds) || r.labelIds.some(label => typeof label !== "string" || !label) ||
          new Set(r.labelIds).size !== r.labelIds.length) throw {};
      return r.id === id && r.threadId === threadId && r.labelIds.length === labelIds.length &&
        r.labelIds.every(label => labelIds.includes(label));
    }));
    console.log(JSON.stringify({ value: results }));
  `);

const scopeFailure = () =>
  gmailFailure("Executor Gmail profile unverified", { scope: true });

const validLabels = (message: MessageLabels) =>
  new Set(message.labelIds).size === message.labelIds.length;

const metadataFrom = (row: typeof metadata.Type): MessageMetadata | null => {
  const from = row.payload.headers.filter(
    ({ name }) => name.toLowerCase() === "from"
  );
  const subject = row.payload.headers.filter(
    ({ name }) => name.toLowerCase() === "subject"
  );
  const sender = from[0]?.value;
  if (
    !sender?.trim() ||
    from.length !== 1 ||
    subject.length > 1 ||
    !validLabels(row)
  ) {
    return null;
  }
  return {
    from: sender,
    id: row.id,
    labelIds: row.labelIds,
    snippet: row.snippet ?? "",
    snippetPresent: row.snippet !== undefined,
    subject: subject[0]?.value ?? "",
    threadId: row.threadId,
  };
};

const build = Effect.gen(function* buildMessages() {
  const verifiedMailbox = yield* executorMailbox;
  return {
    open: (mode: "dry-run" | "write") =>
      Effect.gen(function* openMessages() {
        const mailbox = yield* verifiedMailbox();
        if (!mailbox) {
          return yield* scopeFailure();
        }
        const session = yield* mailbox.connect;
        const run = (method: Method, input: object, minimal = false) =>
          session.runCompleted(
            command(method, mailbox.account, input, minimal)
          );
        const path = { userId: "me" };
        const verifyProfile = Effect.gen(function* verifyProfile() {
          const value = yield* run("profile", {
            path,
            query: { fields: "emailAddress" },
          });
          const current = yield* decode(profile, value);
          if (current.emailAddress !== mailbox.email) {
            return yield* scopeFailure();
          }
        });
        yield* verifyProfile;
        return {
          binding: mailbox.binding,
          checkLabels: (expected: readonly MessageLabels[]) =>
            Effect.gen(function* recheckLabels() {
              const value = yield* session.runCompleted(
                checkLabelsCode(mailbox.account, expected),
                { reserveNextCall: true }
              );
              const results = yield* decode(
                Schema.Array(Schema.Boolean),
                value
              );
              if (results.length !== expected.length) {
                return yield* gmailFailure(
                  "Executor Gmail invalid label check"
                );
              }
              return results;
            }),
          get: (id: string) =>
            Effect.gen(function* getMetadata() {
              const value = yield* run("get", {
                path: { ...path, id },
                query: {
                  fields: "id,threadId,labelIds,snippet,payload/headers",
                  format: "metadata",
                  metadataHeaders: ["From", "Subject"],
                },
              });
              const row = metadataFrom(yield* decode(metadata, value));
              if (!row || row.id !== id) {
                return yield* gmailFailure("Executor Gmail metadata mismatch");
              }
              return row;
            }),
          labels: (id: string) =>
            Effect.gen(function* getLabels() {
              const value = yield* run(
                "get",
                {
                  path: { ...path, id },
                  query: labelQuery,
                },
                true
              );
              const row = yield* decode(labels, value);
              if (!validLabels(row)) {
                return yield* gmailFailure("Executor Gmail invalid labels");
              }
              return row;
            }),
          list: (cursor: string | null, limit: number) =>
            Effect.gen(function* list() {
              const value = yield* run("list", {
                path,
                query: {
                  fields:
                    "nextPageToken,messages(id,threadId),resultSizeEstimate",
                  includeSpamTrash: false,
                  maxResults: limit,
                  ...(cursor === null ? {} : { pageToken: cursor }),
                  q: "is:unread in:inbox",
                },
              });
              const result = yield* decode(page, value);
              if (
                result.messages === undefined &&
                result.nextPageToken === undefined &&
                result.resultSizeEstimate === undefined
              ) {
                return yield* gmailFailure("Executor Gmail unrecognized page");
              }
              const entries = result.messages ?? [];
              if (
                entries.length > limit ||
                new Set(entries.map((entry) => entry.id)).size !==
                  entries.length
              ) {
                return yield* gmailFailure("Executor Gmail invalid page");
              }
              return { entries, next: result.nextPageToken ?? null };
            }),
          mutate: (ids: readonly string[]) =>
            mode === "write" && ids.length > 0 && ids.length <= 50
              ? run("modify", {
                  body: { ids, removeLabelIds: ["INBOX"] },
                  path,
                }).pipe(Effect.asVoid)
              : Effect.fail(scopeFailure()),
          reverify: verifyProfile,
        };
      }),
  };
});

export class ExecutorMessages extends Context.Service<
  ExecutorMessages,
  Effect.Success<typeof build>
>()("homelab/email-triage/ExecutorMessages") {}

export type MessageMailbox = Effect.Success<
  ReturnType<Effect.Success<typeof build>["open"]>
>;
export const ExecutorMessagesLive = Layer.effect(ExecutorMessages, build);
