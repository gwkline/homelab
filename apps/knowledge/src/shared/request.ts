import { Clock, Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import type { HttpServerResponse as HttpServerResponseModule } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";

import { RequestId, requestIdFrom } from "./request-id.ts";

export interface RequestLogFields {
  readonly durationMs: number;
  readonly method: string;
  readonly path: string;
  readonly requestId: string;
  readonly status: number;
}

// Query strings stay out of the log: they can carry a caller's search text.
export const requestLogFields = (
  request: Pick<HttpServerRequest.HttpServerRequest, "method" | "originalUrl">,
  response: Pick<HttpServerResponseModule.HttpServerResponse, "status">,
  requestId: string,
  durationMs: number
): RequestLogFields => ({
  durationMs,
  method: request.method,
  path: new URL(request.originalUrl, "http://request.invalid").pathname,
  requestId,
  status: response.status,
});

// slop: HttpApiMiddleware.Service builds the middleware key through a factory
// call; the runtime class is correct and the lint autofix would corrupt it.
// oxlint-disable-next-line unicorn/throw-new-error
export class RequestContext extends HttpApiMiddleware.Service<
  RequestContext,
  { provides: RequestId }
>()("knowledge/RequestContext") {}

// Correlation id for the whole request, then one completion line so an
// operator can pair a response with the work that produced it.
export const requestContextLayer: Layer.Layer<RequestContext> = Layer.succeed(
  RequestContext
)((effect) =>
  Effect.gen(function* requestContext() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const startedAt = yield* Clock.currentTimeMillis;
    const response = yield* Effect.provideService(effect, RequestId, requestId);
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt;
    yield* Effect.logInfo("request").pipe(
      Effect.annotateLogs({
        ...requestLogFields(request, response, requestId, durationMs),
      })
    );
    return response;
  })
);
