import {
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
  KnowledgeSourceList,
} from "@homelab/domain/knowledge";
import { Config, Duration, Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { decodeRecordId, decodeSearchRequest } from "./decode.ts";
import type { KnowledgeClientError } from "./errors.ts";
import { knowledgeClientError } from "./errors.ts";
import { KnowledgeClient } from "./knowledge-client.ts";
import type { KnowledgeClientService } from "./knowledge-client.ts";

const DEFAULT_TIMEOUT_MS = 5000;

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

const notConfigured = (): KnowledgeClientError =>
  knowledgeClientError("config", "knowledge API is not configured");

const invalidRequest = (message: string): KnowledgeClientError =>
  knowledgeClientError("invalid-request", message);

// A non-2xx answer is an http failure carrying the status the API chose;
// a 404 therefore stays a 404 for the caller instead of becoming a decode
// problem.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  KnowledgeClientError
> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      knowledgeClientError("http", `knowledge API answered ${status}`, status)
    );
  }
  return Effect.succeed(response);
};

const malformed = (): KnowledgeClientError =>
  knowledgeClientError("decode", "knowledge API returned a malformed answer");

const decodeSources = (
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<KnowledgeSourceList, KnowledgeClientError> =>
  HttpClientResponse.schemaBodyJson(KnowledgeSourceList)(response).pipe(
    Effect.mapError(malformed)
  );

const decodeJob = (
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<KnowledgeIngestJob, KnowledgeClientError> =>
  HttpClientResponse.schemaBodyJson(KnowledgeIngestJob)(response).pipe(
    Effect.mapError(malformed)
  );

const decodeSearch = (
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<KnowledgeSearchResponse, KnowledgeClientError> =>
  HttpClientResponse.schemaBodyJson(KnowledgeSearchResponse)(response).pipe(
    Effect.mapError(malformed)
  );

// The live layer. Base and token are optional at construction so an
// unconfigured deployment still gets a client that answers "config" per
// call; the consumer then renders "not configured" instead of failing to boot.
export const KnowledgeClientLive = Layer.effect(
  KnowledgeClient,
  Effect.gen(function* () {
    const base = yield* Config.option(Config.String("KNOWLEDGE_API_BASE"));
    const token = yield* Config.option(Config.String("KNOWLEDGE_API_TOKEN"));
    const timeoutMs = yield* Config.Number("KNOWLEDGE_TIMEOUT_MS").pipe(
      Config.withDefault(DEFAULT_TIMEOUT_MS)
    );
    const http = yield* HttpClient.HttpClient;

    const send = (
      method: "GET" | "POST",
      path: string,
      body?: unknown
    ): Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      KnowledgeClientError
    > =>
      Effect.gen(function* () {
        if (Option.isNone(base) || Option.isNone(token)) {
          return yield* notConfigured();
        }
        let request = HttpClientRequest.make(method)(
          `${withoutTrailingSlash(base.value)}${path}`
        ).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json",
            authorization: `Bearer ${token.value}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          })
        );
        if (body !== undefined) {
          request = yield* HttpClientRequest.bodyJson(request, body).pipe(
            Effect.mapError(() =>
              invalidRequest("the knowledge request body cannot be encoded")
            )
          );
        }
        return yield* http.execute(request).pipe(
          Effect.mapError(() =>
            knowledgeClientError("network", "cannot reach the knowledge API")
          ),
          Effect.timeoutOption(Duration.millis(timeoutMs)),
          Effect.flatMap((result) =>
            Effect.fromOption(result, () =>
              knowledgeClientError(
                "timeout",
                `knowledge API timed out after ${timeoutMs}ms`
              )
            )
          ),
          Effect.flatMap(checkedStatus)
        );
      });

    const service: KnowledgeClientService = {
      listSources: send("GET", "/v1/sources").pipe(
        Effect.flatMap(decodeSources),
        Effect.map((list) => list.sources)
      ),
      search: (request) =>
        decodeSearchRequest(request).pipe(
          Effect.flatMap((valid) =>
            send("POST", "/v1/search", valid).pipe(Effect.flatMap(decodeSearch))
          )
        ),
      syncJob: (jobId) =>
        decodeRecordId(jobId).pipe(
          Effect.flatMap((id) =>
            send("GET", `/v1/sync-jobs/${encodeURIComponent(id)}`).pipe(
              Effect.flatMap(decodeJob)
            )
          )
        ),
      triggerSync: (sourceId) =>
        decodeRecordId(sourceId).pipe(
          Effect.flatMap((id) =>
            send("POST", `/v1/sources/${encodeURIComponent(id)}/sync`).pipe(
              Effect.flatMap(decodeJob)
            )
          )
        ),
    };
    return KnowledgeClient.of(service);
  })
);
