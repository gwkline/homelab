import { randomUUID } from "node:crypto";

import { NodeFileSystem } from "@effect/platform-node";
import type { AuditEntry } from "@homelab/api/actions";
import type {
  KnowledgeJobResult,
  KnowledgeSourcesResult,
} from "@homelab/api/knowledge";
import {
  KnowledgeIngestJob,
  KnowledgeSourceList,
} from "@homelab/domain/knowledge";
import {
  Clock,
  Config,
  Context,
  Effect,
  Layer,
  Schema,
  Semaphore,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { appendActionAudit } from "../action-audit.ts";
import { kubeTransport } from "../action-kube-transport.ts";
import type { KnowledgeSearchFetch, SearchConfig } from "./knowledge-search.ts";
import {
  baseUrl,
  knowledgeConfig,
  readBoundedBody,
} from "./knowledge-search.ts";

type Sources = typeof KnowledgeSourcesResult.Type;
type Job = typeof KnowledgeJobResult.Type;

interface Corpus {
  readonly list: (actor: string) => Effect.Effect<Sources>;
  readonly job: (jobId: string) => Effect.Effect<Job>;
  readonly sync: (sourceId: string, actor: string) => Effect.Effect<Job>;
}

const corpusRequest = (
  base: string | null,
  token: string | undefined,
  fetcher: KnowledgeSearchFetch
) =>
  Effect.fnUntraced(
    function* <A, I>(
      method: "GET" | "POST",
      path: string,
      schema: Schema.Codec<A, I>
    ) {
      if (!base || !token) {
        return { _tag: "unconfigured" } as const;
      }
      const response = yield* Effect.tryPromise({
        catch: () => "transport" as const,
        try: (signal) =>
          fetcher(`${base}${path}`, {
            headers: {
              accept: "application/json",
              authorization: `Bearer ${token}`,
            },
            method,
            redirect: "error",
            signal,
          }),
      });
      if (response.status === 401 || response.status === 403) {
        return { _tag: "denied" } as const;
      }
      if (response.status === 404) {
        return { _tag: "notFound" } as const;
      }
      if (!response.ok) {
        return { _tag: "unavailable" } as const;
      }
      const raw = yield* readBoundedBody(response);
      const data = yield* Schema.decodeUnknownEffect(schema)(raw);
      return { _tag: "available", data } as const;
    },
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => ({ _tag: "unavailable" }) as const)
  );

const syncSource = (
  namespace: string | undefined,
  actors: ReadonlySet<string>,
  request: ReturnType<typeof corpusRequest>,
  audit: (entry: AuditEntry) => Effect.Effect<void, unknown>
): Corpus["sync"] =>
  Effect.fnUntraced(function* (
    sourceId: string,
    actor: string
  ): Effect.fn.Return<Job> {
    if (!actors.has(actor)) {
      return { _tag: "denied" };
    }
    if (namespace === undefined) {
      return { _tag: "unconfigured" };
    }
    const entry: AuditEntry = {
      action: "SyncKnowledgeSource",
      actor,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      id: randomUUID(),
      phase: "requested",
      target: { name: sourceId, namespace },
    };
    if ((yield* Effect.result(audit(entry)))._tag === "Failure") {
      return { _tag: "unavailable" };
    }
    const result = yield* request(
      "POST",
      `/v1/sources/${encodeURIComponent(sourceId)}/sync`,
      KnowledgeIngestJob
    );
    const accepted =
      result._tag === "available" &&
      result.data.namespace === namespace &&
      result.data.sourceId === sourceId;
    const uncertain =
      result._tag === "available" || result._tag === "unavailable";
    let phase: AuditEntry["phase"] = "failed";
    if (accepted) {
      phase = "succeeded";
    } else if (uncertain) {
      phase = "unknown";
    }
    const outcome = yield* Effect.result(
      audit({
        ...entry,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        phase,
      })
    );
    if (outcome._tag === "Failure") {
      return { _tag: "unknownOutcome" };
    }
    if (accepted) {
      return { _tag: "available", job: result.data };
    }
    return result._tag === "available" || result._tag === "unavailable"
      ? { _tag: "unknownOutcome" }
      : result;
  }, Effect.uninterruptible);

export const makeKnowledgeCorpus = (
  config: SearchConfig,
  actors: ReadonlySet<string>,
  audit: (entry: AuditEntry) => Effect.Effect<void, unknown>,
  fetcher: KnowledgeSearchFetch = globalThis.fetch
): Corpus => {
  const { namespace, token } = config;
  const base =
    namespace && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(namespace)
      ? baseUrl(config.apiBase)
      : null;
  const request = corpusRequest(base, token, fetcher);
  return {
    job: (jobId) =>
      Effect.map(
        request(
          "GET",
          `/v1/sync-jobs/${encodeURIComponent(jobId)}`,
          KnowledgeIngestJob
        ),
        (result): Job => {
          if (result._tag !== "available") {
            return result;
          }
          return result.data.namespace === namespace &&
            result.data.jobId === jobId
            ? { _tag: "available", job: result.data }
            : { _tag: "notFound" };
        }
      ),
    list: (actor) =>
      Effect.map(
        request("GET", "/v1/sources", KnowledgeSourceList),
        (result): Sources =>
          result._tag === "available"
            ? {
                _tag: "available",
                canSync: actors.has(actor),
                sources: result.data.sources.filter(
                  (source) => source.namespace === namespace
                ),
              }
            : result
      ),
    sync: syncSource(
      base && token ? namespace : undefined,
      actors,
      request,
      audit
    ),
  };
};

export class KnowledgeCorpus extends Context.Service<KnowledgeCorpus, Corpus>()(
  "console/KnowledgeCorpus"
) {
  static readonly layer = Layer.effect(
    KnowledgeCorpus,
    Effect.gen(function* () {
      const config = yield* knowledgeConfig;
      const configured = yield* Config.String("CONSOLE_ACTION_ACTORS").pipe(
        Config.withDefault("")
      );
      const actors = new Set(configured.split(/[\s,]+/u).filter(Boolean));
      const send = yield* Effect.result(kubeTransport);
      const service = makeKnowledgeCorpus(config, actors, (entry) =>
        send._tag === "Success"
          ? appendActionAudit(send.success, entry)
          : Effect.fail(send.failure)
      );
      const permits = yield* Semaphore.make(2);
      const syncPermit = yield* Semaphore.make(1);
      return {
        job: (jobId: string) => permits.withPermit(service.job(jobId)),
        list: (actor: string) => permits.withPermit(service.list(actor)),
        sync: (sourceId: string, actor: string) =>
          syncPermit.withPermit(service.sync(sourceId, actor)),
      };
    })
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeFileSystem.layer)
  );
}
