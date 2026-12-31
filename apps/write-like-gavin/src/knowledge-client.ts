import {
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
} from "@homelab/domain/knowledge";
import { Context, Data, Effect, Layer } from "effect";
import type { Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import type { IngestVersionRequest } from "../../knowledge/server/ingest/contract.ts";
import type { SearchRequest } from "../../knowledge/server/retrieval/contract.ts";
import type { KnowledgeConfig } from "./config.ts";

export type { IngestVersionRequest } from "../../knowledge/server/ingest/contract.ts";

export class KnowledgeRequestError extends Data.TaggedError(
  "KnowledgeRequestError"
)<{
  readonly kind: "transport" | "status" | "response" | "timeout";
  readonly status?: number;
}> {}

const makeKnowledgeClient = (
  config: KnowledgeConfig,
  http: HttpClient.HttpClient
) => {
  const client = HttpClient.withScope(http);
  const url = (path: string) => `${config.knowledgeBaseUrl}${path}`;
  const post = <S extends Schema.Decoder<unknown>>(
    path: string,
    body: IngestVersionRequest | SearchRequest,
    schema: S
  ) =>
    Effect.gen(function* postJson() {
      const response = yield* HttpClientRequest.post(url(path), {
        headers: { authorization: `Bearer ${config.knowledgeToken}` },
      }).pipe(
        HttpClientRequest.bodyJson(body),
        Effect.flatMap(client.execute),
        Effect.mapError(() => new KnowledgeRequestError({ kind: "transport" }))
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* new KnowledgeRequestError({
          kind: "status",
          status: response.status,
        });
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(() => new KnowledgeRequestError({ kind: "response" }))
      );
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: config.timeoutMs,
        orElse: () =>
          Effect.fail(new KnowledgeRequestError({ kind: "timeout" })),
      })
    );

  return {
    ingest: (body: IngestVersionRequest) =>
      post("/v1/ingest/version", body, KnowledgeIngestJob),
    ready: () =>
      client.get(url("/readyz")).pipe(
        Effect.map(({ status }) => status >= 200 && status < 300),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: Math.min(1000, config.timeoutMs),
          orElse: () => Effect.succeed(false),
        }),
        Effect.orElseSucceed(() => false)
      ),
    search: (body: SearchRequest) =>
      post("/v1/search", body, KnowledgeSearchResponse),
  };
};

export type KnowledgeOperations = ReturnType<typeof makeKnowledgeClient>;

export const KnowledgeClient = Context.Service<{
  readonly forConfig: (config: KnowledgeConfig) => KnowledgeOperations;
}>("@homelab/write-like-gavin/KnowledgeClient");

export const KnowledgeClientLive = Layer.effect(
  KnowledgeClient,
  HttpClient.HttpClient.pipe(
    Effect.map((http) => ({
      forConfig: (config: KnowledgeConfig) => makeKnowledgeClient(config, http),
    }))
  )
).pipe(
  Layer.provide(
    FetchHttpClient.layer.pipe(
      Layer.provide(
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })
      )
    )
  )
);
