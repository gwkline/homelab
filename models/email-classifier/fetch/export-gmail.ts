// Gmail metadata export for the email action classifier, over the same
// Executor v2 MCP transport email-triage uses. Read-only: no writes.
//
//   node --experimental-strip-types models/email-classifier/fetch/export-gmail.ts \
//     [list | fetch-archive <ids> | fetch-threads <ids>]
//
// Ids are space- or comma-separated. Each fetched message is one compact
// JSON line:
//   {"L":[labelIds],"d":internalDateMs,"f":From,"i":id,"n":snippet,
//    "s":Subject,"t":threadId}
//
// The export needs internalDate, page tokens and whole threads, so it calls
// the Executor Gmail app's generated Gmail API tools
// (tools.gmail.api.users.*), not the curated search/readMessage ones.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  NodeHttpClient,
  NodeRuntime,
  NodeServices,
} from "@effect/platform-node";
import { Config, Console, Effect, Layer, Option, Schema } from "effect";
import { Argument, Command } from "effect/cli";

import { gmailFailure } from "../../../apps/email-triage/src/domain.ts";
import {
  connectExecutor,
  findBatch,
} from "../../../apps/email-triage/src/gmail/executor.ts";

const ARCHIVE_QUERY = "in:archive -in:inbox -in:sent after:2025/05/19";
const MAX_PAGES = 60;
// sample every Nth archived id
const STRIDE = 10;
const IDS_PER_LINE = 500;
// concurrent gets per batch: ~25-30 req/s, under quota
const BATCH = 6;
const GAP_MS = 50;
// ids per execute: Executor allows 100 tool calls per execution and an
// archived message may take two
const CHUNK = 48;

const TOOLS = "tools.gmail.api.users";

const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

type Executor = Effect.Success<typeof connectExecutor>;

// Executor's log extractor reads "[log] " anywhere as the v1 line prefix,
// so mail text containing it is escaped.
const EMIT = `
const emit = (o) => console.log(JSON.stringify(o).replaceAll("[log] ", "[log]\\\\u0020"));
`;

// The generated tools take { accountId, input }, and the id is only
// published in their signatures.
const accountCode = `${EMIT}
const found = await tools.search.describe({ paths: ["${TOOLS}.gmailUsersMessagesList"] });
const signature = String(found.items?.[0]?.signature ?? "");
const literals = signature.match(/accountId\\??:\\s*"[^"]*"(\\s*\\|\\s*"[^"]*")*/g) ?? [];
const ids = [...new Set(literals.flatMap((l) => [...l.matchAll(/"([^"]*)"/g)].map((m) => m[1])))];
emit({ ok: true, accounts: ids });
`;

const listCode = (
  accountId: string,
  pageToken: string | null
): string => `${EMIT}
const query = { maxResults: 500, q: ${JSON.stringify(ARCHIVE_QUERY)} };
const pageToken = ${JSON.stringify(pageToken)};
if (pageToken) { query.pageToken = pageToken; }
try {
  const r = await ${TOOLS}.gmailUsersMessagesList({
    accountId: ${JSON.stringify(accountId)},
    input: { path: { userId: "me" }, query },
  });
  emit({ ok: true, ids: (r.messages ?? []).map((m) => m.id), next: r.nextPageToken ?? null });
} catch (e) {
  emit({ ok: false, error: String(e) });
}
`;

// Shared by both fetch modes: metadata gets paced in concurrent batches.
const fetchPreamble = (
  accountId: string,
  ids: readonly string[]
): string => `${EMIT}
const ids = ${JSON.stringify(ids)};
const sleep = (ms) => typeof setTimeout === "function"
  ? new Promise((resolve) => setTimeout(resolve, ms))
  : Promise.resolve();
const get = (tool, id) => tool({
  accountId: ${JSON.stringify(accountId)},
  input: {
    path: { userId: "me", id },
    query: { format: "metadata", metadataHeaders: ["From", "Subject"] },
  },
});
const compact = (m) => {
  const headers = m.payload?.headers ?? [];
  const pick = (n) => headers.find((h) => h.name === n)?.value ?? "";
  return {
    L: m.labelIds ?? [],
    d: Number(m.internalDate) || 0,
    f: pick("From").slice(0, 90),
    i: m.id,
    n: (m.snippet ?? "").slice(0, 170),
    s: pick("Subject").slice(0, 110),
  };
};
const paced = async (handle) => {
  const out = [];
  for (let start = 0; start < ids.length; start += ${BATCH}) {
    if (start > 0) { await sleep(${GAP_MS}); }
    out.push(...(await Promise.all(ids.slice(start, start + ${BATCH}).map(handle))));
  }
  return out;
};
`;

// Two attempts: the Gmail connection can drop a single call and a short
// backoff often recovers it.
const archiveCode = (accountId: string, ids: readonly string[]): string => `
${fetchPreamble(accountId, ids)}
const attempt = (id) => get(${TOOLS}.gmailUsersMessagesGet, id);
emit({ batch: await paced(async (id) => {
  try {
    let m;
    try {
      m = await attempt(id);
    } catch {
      await sleep(200);
      m = await attempt(id);
    }
    return { id, row: { ...compact(m), t: m.threadId } };
  } catch (e) {
    return { id, err: String(e).slice(0, 90) };
  }
}) });
`;

const threadsCode = (accountId: string, ids: readonly string[]): string => `
${fetchPreamble(accountId, ids)}
emit({ batch: await paced(async (id) => {
  try {
    const r = await get(${TOOLS}.gmailUsersThreadsGet, id);
    return { id, row: { m: (r.messages ?? []).slice(0, 60).map(compact), t: id } };
  } catch (e) {
    return { id, err: String(e).slice(0, 90) };
  }
}) });
`;

const chunks = <A>(items: readonly A[], size: number): A[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size)
  );

const resolveAccount = Effect.fnUntraced(function* resolveAccount(
  executor: Executor
) {
  const configured = yield* Config.option(Config.String("GMAIL_ACCOUNT_ID"));
  if (Option.isSome(configured)) {
    return configured.value;
  }
  const logs = yield* executor.runCode(accountCode);
  const accounts = logs.flatMap((obj) =>
    Array.isArray(obj.accounts) ? obj.accounts.map(String) : []
  );
  const [only, ...others] = accounts;
  if (only === undefined || others.length > 0) {
    const found = accounts.length > 0 ? ` (${accounts.join(", ")})` : "";
    return yield* gmailFailure(
      `set GMAIL_ACCOUNT_ID: found ${accounts.length} linked Gmail accounts${found}`
    );
  }
  return only;
});

const listArchiveManifest = Effect.fnUntraced(function* listArchiveManifest(
  executor: Executor,
  accountId: string
) {
  const ids: string[] = [];
  let pageToken: string | null = null;
  // Pagination is sequential: each page needs the previous token.
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const logs: readonly Record<string, unknown>[] = yield* executor
      .runCode(listCode(accountId, pageToken))
      .pipe(
        Effect.catch((error) =>
          Effect.succeed([{ error: error.message, ok: false }])
        )
      );
    const result: Record<string, unknown> | undefined = logs.find(
      (obj) => "ok" in obj
    );
    if (result?.ok !== true || !Array.isArray(result.ids)) {
      const reason = toJson(result?.error ?? "no result");
      yield* Console.log(`ARCH_LIST_FAIL p${page} ${reason.slice(0, 200)}`);
      break;
    }
    ids.push(...result.ids.map(String));
    if (typeof result.next !== "string" || result.next === "") {
      break;
    }
    pageToken = result.next;
  }
  yield* Console.log(`TOTAL_SEEN ${ids.length}`);
  const sampled = ids.filter((_, i) => i % STRIDE === 0);
  for (const [index, line] of chunks(sampled, IDS_PER_LINE).entries()) {
    yield* Console.log(`IDS ${index * IDS_PER_LINE} ${line.join(",")}`);
  }
});

const fetchChunks = Effect.fnUntraced(function* fetchChunks(
  executor: Executor,
  ids: readonly string[],
  code: (chunk: readonly string[]) => string,
  line: (row: Record<string, unknown>) => string
) {
  for (const [index, chunk] of chunks(ids, CHUNK).entries()) {
    if (index > 0) {
      yield* Effect.sleep(`${GAP_MS} millis`);
    }
    const rows = findBatch(yield* executor.runCode(code(chunk)));
    if (rows.length !== chunk.length) {
      return yield* gmailFailure(
        `executor returned ${rows.length} rows for ${chunk.length} ids`
      );
    }
    for (const row of rows) {
      yield* Console.log(line(row));
    }
  }
});

const splitIds = (values: readonly string[]): string[] =>
  values.flatMap((value) => value.split(",")).filter((id) => id !== "");

const withGmail = <A, E, R>(
  use: (executor: Executor, accountId: string) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* connected() {
    const executor = yield* connectExecutor;
    return yield* use(executor, yield* resolveAccount(executor));
  });

const list = withGmail(listArchiveManifest);

const ids = Argument.String("ids").pipe(Argument.variadic());

export const command = Command.make("export-gmail", {}, () => list).pipe(
  Command.withSubcommands([
    Command.make("list", {}, () => list),
    Command.make("fetch-archive", { ids }, (args) =>
      withGmail((executor, accountId) =>
        fetchChunks(
          executor,
          splitIds(args.ids),
          (chunk) => archiveCode(accountId, chunk),
          (row) =>
            "err" in row ? `ARCH_GET_ERR ${String(row.id)}` : toJson(row.row)
        )
      )
    ),
    Command.make("fetch-threads", { ids }, (args) =>
      withGmail((executor, accountId) =>
        fetchChunks(
          executor,
          splitIds(args.ids),
          (chunk) => threadsCode(accountId, chunk),
          (row) =>
            "err" in row
              ? `THREAD_ERR ${String(row.id)}`
              : `THREAD ${toJson(row.row)}`
        )
      )
    ),
  ])
);

const [, invoked] = process.argv;
if (invoked && pathToFileURL(realpathSync(invoked)).href === import.meta.url) {
  Command.run(command, { version: "0.1.0" }).pipe(
    Effect.provide(
      Layer.provideMerge(NodeHttpClient.layerUndici, NodeServices.layer)
    ),
    NodeRuntime.runMain
  );
}
