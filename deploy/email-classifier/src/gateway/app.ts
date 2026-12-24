import {
  Clock,
  Console,
  Effect,
  Layer,
  Option,
  Schema,
  SchemaIssue,
} from "effect";
import type { HttpServerRequest } from "effect/http";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
} from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import type { GpuPeer } from "./gpu.ts";
import { predictGpu } from "./gpu.ts";

const WorkerReady = Schema.Struct({
  model_version: Schema.String,
  neural: Schema.Boolean,
  ok: Schema.Literal(true),
});
const Health = Schema.Struct({ ok: Schema.Literal(true) });
const Ready = Schema.Struct({
  inference_device: Schema.Literals(["cpu", "GPU preferred · CPU fallback"]),
  model_version: Schema.String,
  ok: Schema.Literal(true),
});
const Unready = Schema.Struct({ ok: Schema.Literal(false) }).pipe(
  HttpApiSchema.status(503)
);
const ModelNotLoaded = Schema.Struct({
  detail: Schema.Literal("model not loaded"),
}).pipe(HttpApiSchema.status(503));
const InternalError = Schema.Literal("Internal Server Error").pipe(
  HttpApiSchema.asText(),
  HttpApiSchema.status(500)
);
const InvalidEmail = Schema.Struct({
  detail: Schema.Array(
    Schema.Struct({
      input: Schema.Unknown,
      loc: Schema.Array(Schema.Union([Schema.String, Schema.Int])),
      msg: Schema.String,
      type: Schema.String,
    })
  ),
}).pipe(HttpApiSchema.status(422));

const TextWithDefault = Schema.String.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(""))
);
const Email = Schema.Struct({
  from: Schema.String,
  snippet: TextWithDefault,
  subject: TextWithDefault,
});
const Prediction = Schema.Struct({
  inference_device: Schema.optionalKey(Schema.String),
  label: Schema.String,
  latency_ms: Schema.Finite,
  model_version: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Finite),
});
const WorkerPrediction = Prediction.mapFields((fields) => ({
  ...fields,
  inference_device: Schema.optionalKey(Schema.NullOr(Schema.String)),
}));

const Api = HttpApi.make("email-classifier").add(
  HttpApiGroup.make("classifier").add(
    HttpApiEndpoint.get("health", "/healthz", { success: Health }),
    HttpApiEndpoint.get("ready", "/readyz", { error: Unready, success: Ready }),
    HttpApiEndpoint.post("predict", "/predict", {
      error: [InvalidEmail, ModelNotLoaded, InternalError],
      payload: Email,
      success: Prediction,
    })
  )
);

interface GatewayConfig {
  readonly peer?: GpuPeer;
  readonly workerUrl: string;
}

const health = (): typeof Health.Type => ({ ok: true });
const unready = (): typeof Unready.Type => ({ ok: false });
const modelNotLoaded = (): typeof ModelNotLoaded.Type => ({
  detail: "model not loaded",
});
const internalError = (): typeof InternalError.Type => "Internal Server Error";

const invalidJson = (): typeof InvalidEmail.Type => ({
  detail: [
    {
      input: {},
      loc: ["body"],
      msg: "JSON decode error",
      type: "json_invalid",
    },
  ],
});
const missingBody = (): typeof InvalidEmail.Type => ({
  detail: [
    { input: null, loc: ["body"], msg: "Field required", type: "missing" },
  ],
});
const decodeObject = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown)
);
const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const decodeEmail = Schema.decodeUnknownEffect(Email, { errors: "all" });
const encodeEmail = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toType(Email))
);
const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const readEmail = Effect.fnUntraced(function* readEmail(
  request: HttpServerRequest.HttpServerRequest
) {
  const text = yield* request.text.pipe(Effect.mapError(invalidJson));
  if (!text) {
    return yield* Effect.fail(missingBody());
  }
  const value = yield* decodeJson(text).pipe(Effect.mapError(invalidJson));
  if (value === null) {
    return yield* Effect.fail(missingBody());
  }
  const object = Option.getOrUndefined(decodeObject(value));
  // FastAPI accepted the field name as well as its public alias.
  const input =
    object && !Object.hasOwn(object, "from") && Object.hasOwn(object, "from_")
      ? { ...object, from: object["from_"] }
      : value;
  return yield* decodeEmail(input).pipe(
    Effect.mapError((error): typeof InvalidEmail.Type => ({
      detail: formatIssues(error.issue).issues.map(({ path }) => {
        const key = path?.[0];
        if (typeof key !== "string" || !object) {
          return {
            input: value,
            loc: ["body"],
            msg: "Input should be a valid dictionary or object to extract fields from",
            type: "model_attributes_type",
          };
        }
        const field =
          key === "from" &&
          !Object.hasOwn(object, key) &&
          Object.hasOwn(object, "from_")
            ? "from_"
            : key;
        return Object.hasOwn(object, field)
          ? {
              input: object[field],
              loc: ["body", field],
              msg: "Input should be a valid string",
              type: "string_type",
            }
          : {
              input: value,
              loc: ["body", field],
              msg: "Field required",
              type: "missing",
            };
      }),
    }))
  );
});

const decodeReady = HttpClientResponse.schemaBodyJson(WorkerReady);
const decodePrediction = HttpClientResponse.schemaBodyJson(WorkerPrediction);

const readReady = Effect.fnUntraced(
  function* readReady(url: string) {
    const client = yield* HttpClient.HttpClient;
    const res = yield* HttpClient.withScope(client).get(`${url}/readyz`);
    if (res.status !== 200) {
      return yield* Effect.fail(unready());
    }
    return yield* decodeReady(res);
  },
  Effect.scoped,
  Effect.timeout("1 second"),
  Effect.mapError(unready)
);

const predictWorker = Effect.fnUntraced(function* predictWorker(
  url: string,
  body: string
) {
  const client = yield* HttpClient.HttpClient;
  const res = yield* HttpClient.withScope(client)
    .execute(
      HttpClientRequest.post(`${url}/predict`).pipe(
        HttpClientRequest.bodyText(body, "application/json")
      )
    )
    .pipe(Effect.mapError(internalError));
  if (res.status === 503) {
    return yield* Effect.fail(modelNotLoaded());
  }
  if (res.status !== 200) {
    return yield* Effect.fail(internalError());
  }
  const { inference_device, ...prediction } = yield* decodePrediction(res).pipe(
    Effect.mapError(internalError)
  );
  return typeof inference_device === "string"
    ? { ...prediction, inference_device }
    : prediction;
}, Effect.scoped);

const round = (value: number, places: number): number => {
  const scale = 10 ** places;
  const below = Math.floor(value * scale);
  return (value * 2 ** (places + 1)) % 2 === 1 && below % 2 === 0
    ? below / scale
    : Number(value.toFixed(places));
};

const predict = Effect.fnUntraced(function* predict(
  config: GatewayConfig,
  request: HttpServerRequest.HttpServerRequest
) {
  const email = yield* readEmail(request);
  const worker = yield* readReady(config.workerUrl).pipe(
    Effect.mapError(modelNotLoaded)
  );
  const body = yield* encodeEmail(email).pipe(Effect.mapError(internalError));
  if (worker.neural && config.peer) {
    const started = yield* Clock.currentTimeNanos;
    const gpu = yield* predictGpu(config.peer, body, worker.model_version).pipe(
      Effect.tapError((error) =>
        Console.warn(
          `GPU classifier unavailable (${error.errorName}); using CPU`
        )
      ),
      Effect.option
    );
    if (Option.isSome(gpu)) {
      const finished = yield* Clock.currentTimeNanos;
      const { label, probabilities, model_version } = gpu.value;
      return {
        inference_device: "cuda:0",
        label,
        latency_ms: round(Number(finished - started) / 1_000_000, 1),
        model_version,
        probabilities: {
          archive: round(probabilities.archive, 4),
          "mark-read": round(probabilities["mark-read"], 4),
          respond: round(probabilities.respond, 4),
        },
      };
    }
  }
  return yield* predictWorker(config.workerUrl, body);
});

export const gatewayConfig = (env: NodeJS.ProcessEnv): GatewayConfig => ({
  ...(env["GPU_CLASSIFIER_ADDRESS"] && env["GPU_CLASSIFIER_HOSTNAME"]
    ? {
        peer: {
          address: env["GPU_CLASSIFIER_ADDRESS"],
          hostname: env["GPU_CLASSIFIER_HOSTNAME"],
        },
      }
    : {}),
  workerUrl: (env["WORKER_URL"] || "http://127.0.0.1:8081").replace(/\/$/u, ""),
});

export const gatewayRoutes = (config: GatewayConfig) =>
  HttpApiBuilder.layer(Api).pipe(
    Layer.provide(
      HttpApiBuilder.group(Api, "classifier", (handlers) =>
        handlers
          .handle("health", () => Effect.succeed(health()))
          .handle("ready", () =>
            readReady(config.workerUrl).pipe(
              Effect.map(({ model_version, neural }): typeof Ready.Type => ({
                inference_device:
                  neural && config.peer
                    ? "GPU preferred · CPU fallback"
                    : "cpu",
                model_version,
                ok: true,
              }))
            )
          )
          .handleRaw("predict", ({ request }) => predict(config, request))
      )
    ),
    HttpRouter.provideRequest(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })
    )
  );
