import { setTimeout as delay } from "node:timers/promises";

import { Schema } from "effect";

import { NAMESPACE_PATTERN } from "./contract.ts";
import { JobStateSchema, SourceKindSchema } from "./store.ts";

export const ReconcileSettingsSchema = Schema.Struct({
  jobTimeoutMs: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(2_147_483_647)
  ),
  maxFailures: Schema.Natural,
  maxStalenessSeconds: Schema.Natural,
  namespace: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(NAMESPACE_PATTERN))
  ),
});
export type ReconcileSettings = typeof ReconcileSettingsSchema.Type;

const SourceSchema = Schema.Struct({
  kind: SourceKindSchema,
  lastSyncAt: Schema.NullOr(Schema.String),
  namespace: Schema.NonEmptyString,
  sourceId: Schema.NonEmptyString,
});
type Source = typeof SourceSchema.Type;

const readSources = Schema.decodeUnknownSync(
  Schema.Struct({ sources: Schema.Array(SourceSchema) })
);
const readJob = Schema.decodeUnknownSync(
  Schema.Struct({
    finishedAt: Schema.NullOr(Schema.String),
    jobId: Schema.NonEmptyString,
    kind: Schema.Literal("source_sync"),
    namespace: Schema.NonEmptyString,
    sourceId: Schema.NonEmptyString,
    status: JobStateSchema,
  })
);

interface ReconcileClient {
  baseUrl: string;
  fetcher?: typeof fetch;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
  token: string;
}

interface SourceOutcome {
  readonly lastSyncAt: string | null;
  readonly namespace: string;
  readonly sourceId: string;
  readonly status: "succeeded" | "dead" | "timeout" | "request_failed";
}

type RequestJson = (
  path: string,
  method: "GET" | "POST",
  timeoutMs: number
) => Promise<unknown>;

const RESPONSE_STATUS = "ingest responded ";

const requestJson =
  (base: URL, token: string, fetcher: typeof fetch): RequestJson =>
  async (path, method, timeoutMs) => {
    const res = await fetcher(new URL(path, base), {
      headers: { authorization: `Bearer ${token}` },
      method,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`${RESPONSE_STATUS}${res.status}`);
    }
    const result: unknown = await res.json();
    return result;
  };

const isTimeout = (error: unknown) =>
  error instanceof DOMException && error.name === "TimeoutError";

// `fetch` rejects with a TypeError when no HTTP response arrived.
const neverConnected = (error: unknown) =>
  error instanceof TypeError && !isTimeout(error);

// A fresh pod can out-run kube-router's policy sync and have its first
// connections rejected, so a refused connect is retried for this long.
const CONNECT_WINDOW_MS = 30_000;

const listSources = async (
  request: RequestJson,
  now: () => number,
  pause: (ms: number) => Promise<void>,
  timeoutMs: number
) => {
  const deadline = now() + CONNECT_WINDOW_MS;
  for (;;) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- each attempt decides whether to retry
      return readSources(await request("/v1/sources", "GET", timeoutMs));
    } catch (error) {
      if (!neverConnected(error) || now() >= deadline) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- retries must wait between attempts
      await pause(2000);
    }
  }
};

// Names why a run could not start without echoing any response body.
export const reconcileFailureReason = (error: unknown) => {
  if (isTimeout(error)) {
    return "ingest request timed out";
  }
  if (error instanceof Error && error.message.startsWith(RESPONSE_STATUS)) {
    return error.message;
  }
  if (neverConnected(error)) {
    // Bun sets the system code on the error, Node on its cause.
    const { cause, code = cause?.code } = error as {
      cause?: { code?: unknown };
      code?: unknown;
    };
    return typeof code === "string"
      ? `ingest unreachable (${code})`
      : "ingest unreachable";
  }
  return "invalid configuration or ingest response";
};

const reconcileSource = async (
  source: Source,
  request: RequestJson,
  now: () => number,
  pause: (ms: number) => Promise<void>,
  jobTimeoutMs: number
): Promise<SourceOutcome> => {
  const { lastSyncAt, namespace, sourceId } = source;
  const result = { lastSyncAt, namespace, sourceId };
  const deadline = now() + jobTimeoutMs;
  const remaining = () => Math.max(0, deadline - now());
  try {
    let job = readJob(
      await request(
        `/v1/sources/${encodeURIComponent(sourceId)}/sync`,
        "POST",
        remaining()
      )
    );
    const { jobId } = job;
    while (remaining() > 0) {
      if (
        job.jobId !== jobId ||
        job.sourceId !== sourceId ||
        job.namespace !== namespace
      ) {
        return { ...result, status: "request_failed" };
      }
      if (job.status === "succeeded") {
        return { ...result, lastSyncAt: job.finishedAt, status: job.status };
      }
      if (job.status === "dead") {
        return { ...result, status: job.status };
      }
      // oxlint-disable-next-line no-await-in-loop -- polling must wait between attempts
      await pause(Math.min(1000, remaining()));
      if (remaining() > 0) {
        job = readJob(
          // oxlint-disable-next-line no-await-in-loop -- each result decides whether to poll again
          await request(
            `/v1/sync-jobs/${encodeURIComponent(jobId)}`,
            "GET",
            remaining()
          )
        );
      }
    }
  } catch (error) {
    if (remaining() > 0 && !isTimeout(error)) {
      return { ...result, status: "request_failed" };
    }
  }
  return { ...result, status: "timeout" };
};

export const reconcileGithubSources = async (
  client: ReconcileClient,
  settings: ReconcileSettings
) => {
  const options = Schema.decodeUnknownSync(ReconcileSettingsSchema)(settings);
  const {
    baseUrl,
    fetcher = fetch,
    now = Date.now,
    pause = delay,
    token,
  } = client;
  const base = new URL(baseUrl);
  if (
    (base.protocol !== "http:" && base.protocol !== "https:") ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/" ||
    token.trim() === ""
  ) {
    throw new Error("invalid ingest URL or token");
  }
  const request = requestJson(base, token, fetcher);
  const { sources } = await listSources(
    request,
    now,
    pause,
    Math.min(30_000, options.jobTimeoutMs)
  );
  const selected = sources.filter(
    (source) =>
      source.kind === "github" &&
      (options.namespace === undefined ||
        source.namespace === options.namespace)
  );
  const outcomes = await Promise.all(
    selected.map((source) =>
      reconcileSource(source, request, now, pause, options.jobTimeoutMs)
    )
  );
  const cutoff = now() - options.maxStalenessSeconds * 1000;
  const results = outcomes.map((outcome) => {
    const finished =
      outcome.lastSyncAt === null ? Number.NaN : Date.parse(outcome.lastSyncAt);
    return {
      ...outcome,
      stale: !Number.isFinite(finished) || finished < cutoff,
    };
  });
  const failed = results.filter(
    (result) => result.status !== "succeeded"
  ).length;
  const stale = results.filter((result) => result.stale).length;
  return {
    failed,
    maxFailures: options.maxFailures,
    maxStalenessSeconds: options.maxStalenessSeconds,
    ok: failed <= options.maxFailures && stale === 0,
    results,
    stale,
  };
};
