#!/usr/bin/env node
// Brief knowledge context: asks knowledge-retrieval for material relevant to
// one factory issue and writes a cited, budget-bounded record that run.sh
// embeds in the worker brief. The record carries the derived queries, the
// retrieval settings and each citation's provenance, so the agent can verify
// what it was given.
//
// The one rule that outranks everything else here is fail-open: a knowledge
// outage must never fail the brief. Every path — no service, no token, an
// unreachable or slow service, a payload that breaks the contract — writes a
// record with an explicit status and exits 0. The worker runs without context
// rather than not at all.
//
// The retrieval contract and response shapes live in @homelab/domain
// (`knowledge.ts`), the same schemas the knowledge-client package decodes
// against. This module is the factory's reader of that contract; it does not
// re-declare the corpus types.
//
// Statuses mirror the shell tool this ports:
//   ok          citations selected (no survivors is "empty", not "ok")
//   empty       service answered but nothing relevant survived the filters
//   disabled    KNOWLEDGE_SEARCH_URL unset; the feature is off for this run
//   unavailable unreachable, auth failure, non-2xx, or a broken payload
//   timeout     a request exceeded KNOWLEDGE_TIMEOUT seconds
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  KnowledgeAnchor,
  KnowledgeRetrievalMode,
  KnowledgeSearchResponse,
  KnowledgeSourceRefKind,
  KnowledgeVersionStatus,
} from "@homelab/domain/knowledge";
import type { KnowledgeHit } from "@homelab/domain/knowledge";
import {
  Console,
  Data,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Result,
  Schema,
  SchemaGetter,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

// One place for the status vocabulary so the record schema and the code agree;
// a value outside it is a decode issue, never a new mode.
export const KnowledgeStatus = Schema.Literals([
  "ok",
  "empty",
  "disabled",
  "unavailable",
  "timeout",
]);

// A run with no usable query ends before contacting the service.
const FailureStatus = Schema.Literals([
  "disabled",
  "empty",
  "unavailable",
  "timeout",
]);

// Which part of the issue a query came from: the title, the body, or the
// path-like tokens lifted out of the body. Kept literal so the record and the
// prompt render a closed set.
const QueryKind = Schema.Literals(["title", "body", "paths"]);

const Query = Schema.Struct({
  kind: QueryKind,
  query: Schema.String,
  results: Schema.Natural,
});

// The issue this brief is for. Only the fields that feed query derivation are
// read; absent title/body are legitimate (the collector synthesises some).
const Issue = Schema.Struct({
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const IssueFromJson = Schema.fromJsonString(Issue);

// A blank or missing setting takes its documented default; a present one that
// is not a valid number is an issue for the config decoder to reject, never a
// silent zero. This is the same env-string-to-typed-value seam the collector
// uses.
const positiveInt = (fallback: number) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.Int.check(Schema.isGreaterThan(0)), {
      decode: SchemaGetter.transform((raw: string) => {
        const value = raw.trim();
        return value.length === 0 ? fallback : Number(value);
      }),
      encode: SchemaGetter.transform(String),
    })
  );

const nonNegativeInt = (fallback: number) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), {
      decode: SchemaGetter.transform((raw: string) => {
        const value = raw.trim();
        return value.length === 0 ? fallback : Number(value);
      }),
      encode: SchemaGetter.transform(String),
    })
  );

const finiteNumber = (fallback: number) =>
  Schema.String.pipe(
    Schema.decodeTo(Schema.Finite, {
      decode: SchemaGetter.transform((raw: string) => {
        const value = raw.trim();
        return value.length === 0 ? fallback : Number(value);
      }),
      encode: SchemaGetter.transform(String),
    })
  );

// The assembly settings, decoded once from the CronJob environment. The URL
// and token are deliberately not here: they belong to the HTTP boundary, and
// the record only needs what describes how citations were chosen.
export const KnowledgeSettings = Schema.Struct({
  budgetChars: nonNegativeInt(6000),
  maxChunks: nonNegativeInt(8),
  maxSources: nonNegativeInt(4),
  minScore: finiteNumber(0),
  mode: KnowledgeRetrievalMode,
  namespace: Schema.String,
  timeoutSeconds: positiveInt(5),
  topK: positiveInt(5),
});

const DEFAULT_SETTINGS: typeof KnowledgeSettings.Type = {
  budgetChars: 6000,
  maxChunks: 8,
  maxSources: 4,
  minScore: 0,
  mode: "hybrid",
  namespace: "default",
  timeoutSeconds: 5,
  topK: 5,
};

// One citation as the brief's `Knowledge` schema reads it. The field names are
// snake_case because run.sh embeds this record verbatim in the brief JSON and
// the worker's brief schema expects that shape.
/* oxlint-disable sort-keys -- The legacy JSON record has a fixed field order. */
const CitationSource = Schema.Struct({
  kind: KnowledgeSourceRefKind,
  source_id: Schema.NonEmptyString,
  path: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
});

const CitationVersion = Schema.Struct({
  version_id: Schema.NonEmptyString,
  commit: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  status: KnowledgeVersionStatus,
});

const Citation = Schema.Struct({
  chunk_id: Schema.NonEmptyString,
  document_id: Schema.NonEmptyString,
  title: Schema.String,
  text: Schema.NonEmptyString,
  score: Schema.Finite,
  retrieved_by: Schema.Array(QueryKind).check(Schema.isMinLength(1)),
  source: CitationSource,
  version: CitationVersion,
  anchors: Schema.Array(KnowledgeAnchor),
  id: Schema.String.check(Schema.isPattern(/^K[0-9]+$/u)),
});

const Retrieval = Schema.Struct({
  mode: KnowledgeRetrievalMode,
  top_k: Schema.Int.check(Schema.isGreaterThan(0)),
  timeout_seconds: Schema.Int.check(Schema.isGreaterThan(0)),
  budget_chars: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  max_chunks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  max_sources: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  min_score: Schema.Finite,
});

export const KnowledgeRecord = Schema.Struct({
  status: KnowledgeStatus,
  error: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  service_run_ids: Schema.Array(Schema.String),
  queries: Schema.Array(Query),
  retrieval: Retrieval,
  citations: Schema.Array(Citation),
});
/* oxlint-enable sort-keys */

// A failed run: the status to record and the operator line to print. One
// tagged error keeps the fail-open wrapper's catch total instead of guessing
// from message text.
class KnowledgeContextFailure extends Data.TaggedError(
  "KnowledgeContextFailure"
)<{
  readonly status: typeof FailureStatus.Type;
  readonly message: string;
}> {}

const failure = (
  status: typeof FailureStatus.Type,
  message: string
): KnowledgeContextFailure => new KnowledgeContextFailure({ message, status });

// ---------- query derivation ----------

const flatten = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

// The escape character is built from its code so the source carries no control
// character literal; the pattern still matches SGR colour sequences.
const ANSI_ESCAPE = new RegExp(
  `${String.fromCodePoint(27)}\\[[0-9;]*[A-Za-z]`,
  "gu"
);

const stripAnsi = (text: string): string => text.replaceAll(ANSI_ESCAPE, "");

// Path-like tokens are the only path signal available when the brief is
// assembled, so the issue body's paths become a query of their own.
const PATH_PATTERNS: readonly RegExp[] = [
  /[A-Za-z0-9][\p{L}\p{N}_.-]*\/[\p{L}\p{N}_.-]+/gu,
  /[\p{L}\p{N}_-]+\.(?:sh|ts|tsx|js|mjs|cjs|json|ya?ml|md|sql|py|go|rs|toml|tf)/gu,
];

const pathTokens = (body: string): readonly string[] => {
  const tokens: string[] = [];
  for (const pattern of PATH_PATTERNS) {
    for (const [token] of body.matchAll(pattern)) {
      if (token !== undefined && !tokens.includes(token)) {
        tokens.push(token);
      }
    }
  }
  return tokens;
};

const QUERY_LIMIT = 500;
const takeChars = (text: string, limit: number): string =>
  [...text].slice(0, limit).join("");
const charCount = (text: string): number => [...text].length;

// Repo, title, body and body paths each contribute at most one query; the same
// text twice is one query, so the service is not asked the same thing twice.
export const deriveQueries = (
  repository: string,
  issue: typeof Issue.Type
): readonly (typeof Query.Type)[] => {
  const queries: (typeof Query.Type)[] = [];
  const add = (kind: typeof QueryKind.Type, text: string): void => {
    const query = takeChars(flatten(text), QUERY_LIMIT);
    if (query.length > 0) {
      queries.push({ kind, query, results: 0 });
    }
  };

  const repoName = repository.includes("/")
    ? repository.slice(repository.lastIndexOf("/") + 1)
    : repository;
  const title = (issue.title ?? "").trim();
  const body = issue.body ?? "";

  if (title.length > 0) {
    add("title", `${repoName} ${title}`);
  }
  const flatBody = flatten(body);
  if (flatBody.length > 0) {
    add("body", takeChars(flatBody, 400));
  }
  const tokens = pathTokens(body).slice(0, 5);
  if (tokens.length > 0) {
    add("paths", tokens.join(" "));
  }

  const seen = new Set<string>();
  return queries.filter((query) => {
    if (seen.has(query.query)) {
      return false;
    }
    seen.add(query.query);
    return true;
  });
};

// ---------- retrieval ----------

const SEARCH_TOKEN_HEADERS = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

// The service's error envelope, read only to name the refusal in the record.
const ApiErrorJson = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  })
);

const refusalCode = (text: string): Effect.Effect<string> =>
  Schema.decodeEffect(ApiErrorJson)(text).pipe(
    Effect.map((body) => body.error.code ?? ""),
    Effect.orElseSucceed(() => "")
  );

// Search one query. A non-2xx answer keeps its status (and the service's code,
// when the body carries one) so the operator can tell auth from an outage; a
// timeout is its own status because the shell contract distinguishes it.
const searchOnce = (
  http: HttpClient.HttpClient,
  settings: typeof KnowledgeSettings.Type,
  searchUrl: string,
  token: string,
  index: number,
  query: typeof Query.Type
): Effect.Effect<KnowledgeSearchResponse, KnowledgeContextFailure> =>
  Effect.gen(function* search() {
    const request = HttpClientRequest.make("POST")(searchUrl).pipe(
      HttpClientRequest.setHeaders(SEARCH_TOKEN_HEADERS(token))
    );
    const withBody = yield* HttpClientRequest.bodyJson(request, query).pipe(
      Effect.mapError(() =>
        failure("unavailable", `query ${index} could not be encoded`)
      )
    );
    const response = yield* http.execute(withBody).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
      }),
      Effect.mapError(() =>
        failure(
          "unavailable",
          `query ${index} failed: cannot reach the knowledge service`
        )
      )
    );
    if (response.status !== 200) {
      const body = yield* response.text.pipe(Effect.option);
      const code = Option.isSome(body) ? yield* refusalCode(body.value) : "";
      const suffix =
        code.length > 0 ? ` (${code.replaceAll(token, "[redacted]")})` : "";
      return yield* failure(
        "unavailable",
        `query ${index} got HTTP ${response.status}${suffix}`
      );
    }
    return yield* HttpClientResponse.schemaBodyJson(KnowledgeSearchResponse)(
      response
    ).pipe(
      Effect.mapError(() =>
        failure(
          "unavailable",
          `query ${index} returned an unparseable response`
        )
      )
    );
  }).pipe(
    Effect.timeoutOption(Duration.seconds(settings.timeoutSeconds)),
    Effect.flatMap((result) =>
      Option.isSome(result)
        ? Effect.succeed(result.value)
        : Effect.fail(
            failure(
              "timeout",
              `query ${index} exceeded ${settings.timeoutSeconds}s (knowledge-service deadline)`
            )
          )
    )
  );

// ---------- assembly ----------

interface Candidate {
  readonly chunk_id: string;
  readonly document_id: string;
  readonly title: string;
  readonly text: string;
  score: number;
  readonly retrieved_by: (typeof QueryKind.Type)[];
  readonly source: typeof CitationSource.Type;
  readonly version: typeof CitationVersion.Type;
  readonly anchors: readonly KnowledgeAnchor[];
}

const roundScore = (score: number): number => Number(score.toFixed(6));

// A hit is citable only if it still has visible text after the ANSI and CRLF
// normalisation the shell applied; one with none would give the agent nothing
// to verify against.
const candidate = (
  hit: KnowledgeHit,
  kind: typeof QueryKind.Type
): Candidate | undefined => {
  const text = stripAnsi(hit.text).replaceAll("\r\n", "\n").trim();
  if (text.length === 0) {
    return undefined;
  }
  return {
    anchors: hit.anchors,
    chunk_id: hit.chunkId,
    document_id: hit.documentId,
    retrieved_by: [kind],
    score: roundScore(hit.scores.fused.score),
    source: {
      kind: hit.source.kind,
      path: hit.source.path,
      source_id: hit.source.sourceId,
      url: hit.source.url,
    },
    text,
    title: stripAnsi(hit.title).trim(),
    version: {
      commit: hit.version.commit,
      created_at: hit.version.createdAt,
      status: hit.version.status,
      version_id: hit.version.versionId,
    },
  };
};

// Dedupe by chunk across queries (best fused score wins, every query that saw
// it recorded), then rank deterministically so the same inputs always produce
// the same brief.
const mergeCandidates = (
  queries: readonly (typeof Query.Type)[],
  responses: readonly KnowledgeSearchResponse[],
  minScore: number
): readonly Candidate[] => {
  const byChunk = new Map<string, Candidate>();
  for (const [index, query] of queries.entries()) {
    const response = responses[index];
    if (response === undefined) {
      continue;
    }
    for (const hit of response.results) {
      if (hit.scores.fused.score < minScore) {
        continue;
      }
      const entry = candidate(hit, query.kind);
      if (entry === undefined) {
        continue;
      }
      const previous = byChunk.get(entry.chunk_id);
      if (previous === undefined) {
        byChunk.set(entry.chunk_id, entry);
        continue;
      }
      if (entry.score > previous.score) {
        previous.score = entry.score;
      }
      if (!previous.retrieved_by.includes(query.kind)) {
        previous.retrieved_by.push(query.kind);
      }
    }
  }
  return [...byChunk.values()].toSorted((left, right) => {
    if (left.score !== right.score) {
      return right.score - left.score;
    }
    if (left.chunk_id < right.chunk_id) {
      return -1;
    }
    if (left.chunk_id > right.chunk_id) {
      return 1;
    }
    return 0;
  });
};

// Budget applied in the shell's order: source cap by rank, chunk cap, then
// whole-chunk fit so a citation is never truncated.
const selectCitations = (
  candidates: readonly Candidate[],
  settings: typeof KnowledgeSettings.Type
): readonly (typeof Citation.Type)[] => {
  const kept: Candidate[] = [];
  const seenSources: string[] = [];
  let used = 0;
  for (const entry of candidates) {
    if (kept.length >= settings.maxChunks) {
      break;
    }
    const sourceId =
      entry.source.source_id || entry.document_id || entry.chunk_id;
    if (
      !seenSources.includes(sourceId) &&
      seenSources.length >= settings.maxSources
    ) {
      continue;
    }
    const size = charCount(entry.text);
    if (used + size > settings.budgetChars) {
      continue;
    }
    if (!seenSources.includes(sourceId)) {
      seenSources.push(sourceId);
    }
    kept.push(entry);
    used += size;
  }
  return kept.map((entry, index) => ({
    anchors: entry.anchors,
    chunk_id: entry.chunk_id,
    document_id: entry.document_id,
    id: `K${index + 1}`,
    retrieved_by: entry.retrieved_by,
    score: entry.score,
    source: entry.source,
    text: entry.text,
    title: entry.title,
    version: entry.version,
  }));
};

const retrievalOf = (
  settings: typeof KnowledgeSettings.Type
): typeof Retrieval.Type => ({
  budget_chars: settings.budgetChars,
  max_chunks: settings.maxChunks,
  max_sources: settings.maxSources,
  min_score: settings.minScore,
  mode: settings.mode,
  timeout_seconds: settings.timeoutSeconds,
  top_k: settings.topK,
});

const recordOf = (
  settings: typeof KnowledgeSettings.Type,
  status: typeof KnowledgeStatus.Type,
  error: string | null,
  queries: readonly (typeof Query.Type)[],
  runIds: readonly string[],
  citations: readonly (typeof Citation.Type)[]
): typeof KnowledgeRecord.Type => ({
  citations,
  error,
  namespace: settings.namespace,
  queries,
  retrieval: retrievalOf(settings),
  service_run_ids: runIds,
  status,
});

// ---------- the run ----------

export interface KnowledgeContextInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly issuePath: string;
  readonly outPath: string;
  readonly repository: string;
}

const blankToDefault = (value: string | undefined, fallback: string): string =>
  value === undefined || value.trim().length === 0 ? fallback : value;

const decodeSettings = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<typeof KnowledgeSettings.Type, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(KnowledgeSettings)({
    budgetChars: blankToDefault(env.KNOWLEDGE_BUDGET_CHARS, ""),
    maxChunks: blankToDefault(env.KNOWLEDGE_MAX_CHUNKS, ""),
    maxSources: blankToDefault(env.KNOWLEDGE_MAX_SOURCES, ""),
    minScore: blankToDefault(env.KNOWLEDGE_MIN_SCORE, ""),
    mode: blankToDefault(env.KNOWLEDGE_MODE, "hybrid"),
    namespace: blankToDefault(env.KNOWLEDGE_NAMESPACE, "default"),
    timeoutSeconds: blankToDefault(env.KNOWLEDGE_TIMEOUT, ""),
    topK: blankToDefault(env.KNOWLEDGE_TOP_K, ""),
  });

// Use the mounted token unless the caller supplies an environment override.
const resolveToken = (
  env: Readonly<Record<string, string | undefined>>,
  fs: FileSystem.FileSystem
): Effect.Effect<string> =>
  Effect.gen(function* resolve() {
    const direct = env.KNOWLEDGE_TOKEN ?? "";
    if (direct.length > 0) {
      return direct;
    }
    const tokenFile = env.KNOWLEDGE_TOKEN_FILE;
    if (tokenFile === undefined || tokenFile.length === 0) {
      return "";
    }
    return yield* fs.readFileString(tokenFile).pipe(
      Effect.map((text) => text.replaceAll(/\s+/gu, "")),
      Effect.orElseSucceed(() => "")
    );
  });

const readIssue = (
  fs: FileSystem.FileSystem,
  issuePath: string
): Effect.Effect<typeof Issue.Type, KnowledgeContextFailure> =>
  fs.readFileString(issuePath).pipe(
    Effect.mapError(() =>
      failure("unavailable", `issue record ${issuePath} unreadable`)
    ),
    Effect.flatMap((text) =>
      Schema.decodeEffect(IssueFromJson)(text).pipe(
        Effect.mapError(() => failure("unavailable", "query derivation failed"))
      )
    )
  );

export const assembleKnowledgeContext = (
  input: KnowledgeContextInput,
  settings: typeof KnowledgeSettings.Type,
  fs: FileSystem.FileSystem,
  http: HttpClient.HttpClient
): Effect.Effect<typeof KnowledgeRecord.Type, KnowledgeContextFailure> =>
  Effect.gen(function* assemble() {
    const searchUrl = input.env.KNOWLEDGE_SEARCH_URL ?? "";
    if (searchUrl.length === 0) {
      return yield* failure("disabled", "KNOWLEDGE_SEARCH_URL not set");
    }
    const token = yield* resolveToken(input.env, fs);
    if (token.length === 0) {
      return yield* failure(
        "unavailable",
        "no knowledge token configured (KNOWLEDGE_TOKEN/KNOWLEDGE_TOKEN_FILE)"
      );
    }
    const issue = yield* readIssue(fs, input.issuePath);
    const queries = deriveQueries(input.repository, issue);
    yield* Console.log(
      `[knowledge] derived ${queries.length} query/ies (title/body/paths from issue + repo)`
    );
    if (queries.length === 0) {
      return yield* failure(
        "empty",
        "no usable queries could be derived from the issue"
      );
    }
    const responses = yield* Effect.forEach(
      queries,
      (query, index) =>
        searchOnce(http, settings, searchUrl, token, index + 1, query),
      { concurrency: 1 }
    );
    const recounted = queries.map((query, index) => ({
      ...query,
      results: responses[index]?.results.length ?? 0,
    }));
    const runIds = responses
      .map((response) => response.runId)
      .filter((runId) => runId.length > 0);
    const citations = selectCitations(
      mergeCandidates(recounted, responses, settings.minScore),
      settings
    );
    return recordOf(
      settings,
      citations.length > 0 ? "ok" : "empty",
      null,
      recounted,
      runIds,
      citations
    );
  });

const legacyFloat = (value: number): string => {
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute < 0.0001 || absolute >= 1e16)) {
    return value
      .toExponential()
      .replace(/e(?<sign>[+-])(?<digit>\d)$/u, "e$<sign>0$<digit>");
  }
  if (Object.is(value, -0)) {
    return "-0.0";
  }
  return Number.isInteger(value) ? `${value}.0` : String(value);
};

const unicodeEscape = (codeUnit: number): string =>
  `\\u${codeUnit.toString(16).padStart(4, "0")}`;

const escapeNonAscii = (text: string): string =>
  text.replaceAll(/[\u007F-\u{10FFFF}]/gu, (char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= 0xff_ff) {
      return unicodeEscape(codePoint);
    }
    const offset = codePoint - 0x1_00_00;
    return (
      unicodeEscape(0xd8_00 + Math.floor(offset / 0x4_00)) +
      unicodeEscape(0xdc_00 + (offset % 0x4_00))
    );
  });

// Keep the JSON layout and ASCII escaping of the record embedded by run.sh.
const renderRecord = (
  record: typeof KnowledgeRecord.Type
): Effect.Effect<string, KnowledgeContextFailure> =>
  Schema.encodeEffect(KnowledgeRecord)(record).pipe(
    Effect.map((encoded) => {
      const scores = encoded.citations.map((citation) => citation.score);
      let citationIndex = 0;
      const text = JSON.stringify(encoded, null, 2).replaceAll(
        /^(?<prefix> +"(?<key>score|min_score)": )-?\d[^,\n]*/gmu,
        (match: string, prefix: string, key: string) => {
          const value =
            key === "min_score"
              ? encoded.retrieval.min_score
              : scores[citationIndex];
          if (key === "score") {
            citationIndex += 1;
          }
          return value === undefined ? match : `${prefix}${legacyFloat(value)}`;
        }
      );
      return `${escapeNonAscii(text)}\n`;
    }),
    Effect.mapError(() =>
      failure("unavailable", "the knowledge record could not be encoded")
    )
  );

const writeRecord = (
  fs: FileSystem.FileSystem,
  outPath: string,
  record: typeof KnowledgeRecord.Type
): Effect.Effect<void> =>
  renderRecord(record).pipe(
    Effect.flatMap((text) => fs.writeFileString(outPath, text)),
    Effect.ignore
  );

// The fail-open entry point: decode settings, assemble, and on any failure
// write an explicit-status record instead of propagating. Returns the record so
// a caller (and a test) can read what was decided.
export const run = (
  input: KnowledgeContextInput
): Effect.Effect<
  typeof KnowledgeRecord.Type,
  never,
  FileSystem.FileSystem | HttpClient.HttpClient
> =>
  Effect.gen(function* runKnowledgeContext() {
    const fs = yield* FileSystem.FileSystem;
    const http = yield* HttpClient.HttpClient;
    const decoded = yield* Effect.result(decodeSettings(input.env));
    const settings = Result.isSuccess(decoded)
      ? decoded.success
      : DEFAULT_SETTINGS;
    const record = yield* (
      Result.isSuccess(decoded)
        ? assembleKnowledgeContext(input, settings, fs, http)
        : Effect.fail<KnowledgeContextFailure>(
            failure("unavailable", "the knowledge configuration is invalid")
          )
    ).pipe(
      Effect.catchTag("KnowledgeContextFailure", (error) =>
        Effect.succeed(
          recordOf(settings, error.status, error.message, [], [], [])
        )
      ),
      Effect.catchDefect(() =>
        Effect.succeed(
          recordOf(
            settings,
            "unavailable",
            "knowledge context assembly crashed",
            [],
            [],
            []
          )
        )
      )
    );
    yield* writeRecord(fs, input.outPath, record);
    if (record.error !== null) {
      yield* Console.error(
        `[knowledge] ${record.status}: ${record.error ?? ""} — run proceeds WITHOUT context`
      );
    }
    return record;
  });

const main = (
  argv: readonly string[]
): Effect.Effect<void, never, FileSystem.FileSystem | HttpClient.HttpClient> =>
  Effect.gen(function* cli() {
    const [repository, issuePath, outPath] = argv;
    if (
      repository === undefined ||
      issuePath === undefined ||
      outPath === undefined
    ) {
      yield* Console.error(
        "[knowledge] usage: knowledge-context <owner/name> <issue.json> <out.json>"
      );
      return;
    }
    const record = yield* run({
      env: process.env,
      issuePath,
      outPath,
      repository,
    });
    if (record.error !== null) {
      return;
    }
    const sources = new Set(
      record.citations.map((citation) => citation.source.source_id)
    );
    const used = record.citations.reduce(
      (total, citation) => total + charCount(citation.text),
      0
    );
    yield* Console.log(
      `[knowledge] ${record.status}: ${record.citations.length} citation(s), ${sources.size} source(s), ${used}/${record.retrieval.budget_chars} chars, ${record.service_run_ids.length} retrieval request(s), namespace ${record.namespace}`
    );
    yield* Console.error(
      `[knowledge] record written: ${outPath} (status ${record.status})`
    );
  });

const AppLayer = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer);

if (
  process.argv[1] !== undefined &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(
    main(process.argv.slice(2)).pipe(Effect.provide(AppLayer))
  );
}
