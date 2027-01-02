import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export const Problem = Schema.Literals([
  "denied",
  "unavailable",
  "invalid",
  "conflict",
  "missing",
  "failed",
]);
export type Problem = typeof Problem.Type;

const requestProblem = (status: number): Problem => {
  switch (status) {
    case 400: {
      return "invalid";
    }
    case 403: {
      return "denied";
    }
    case 404: {
      return "missing";
    }
    case 409: {
      return "conflict";
    }
    case 503: {
      return "unavailable";
    }
    default: {
      return "failed";
    }
  }
};

export const readRecord = <A>(path: string, schema: Schema.Decoder<A>) =>
  sendRecord(HttpClientRequest.get(path), 200).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(schema)(body).pipe(
        Effect.mapError(() => "failed" as const)
      )
    )
  );

export const Mutation = Schema.Struct({
  body: Schema.optionalKey(Schema.Unknown),
  method: Schema.Literals(["POST", "PATCH"]),
  path: Schema.String,
  status: Schema.optionalKey(Schema.Int),
});
export type Mutation = typeof Mutation.Type;

export const writeRecord = ({ body, method, path, status }: Mutation) => {
  const request = HttpClientRequest.make(method)(path);
  return sendRecord(
    body === undefined
      ? request
      : HttpClientRequest.bodyJsonUnsafe(request, body),
    status ?? 200
  );
};

const sendRecord = Effect.fnUntraced(
  function* (request: HttpClientRequest.HttpClientRequest, status: number) {
    const response = yield* HttpClient.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      }),
      Effect.mapError(() => "failed" as const)
    );
    if (response.status !== status) {
      return yield* Effect.fail(requestProblem(response.status));
    }
    return yield* response.json.pipe(Effect.mapError(() => "failed" as const));
  },
  Effect.timeoutOrElse({
    duration: "15 seconds",
    orElse: () => Effect.fail("failed" as const),
  })
);
