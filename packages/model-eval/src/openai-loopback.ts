import { Buffer } from "node:buffer";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

import { Effect, Schema } from "effect";

import { ModelRequest, TokenCount } from "./contract.ts";
import type {
  ModelAdapterService,
  ModelCapabilities,
  ModelIdentity,
} from "./contract.ts";
import { modelAdapterError } from "./errors.ts";
import type { ModelAdapterError } from "./errors.ts";
import { resolveLoopback } from "./policy.ts";
import type { ResolveAddresses } from "./policy.ts";
import { checkedGenerate, defaultCapabilities } from "./request.ts";

interface LoopbackOptions {
  readonly baseUrl: string;
  readonly identity: ModelIdentity;
  readonly limits?: Pick<ModelCapabilities, "maxInputBytes" | "maxOutputBytes">;
  readonly resolveAddresses?: ResolveAddresses;
}

const WireRequest = Schema.fromJsonString(
  Schema.Struct({
    max_tokens: ModelRequest.fields.maxTokens,
    messages: ModelRequest.fields.messages,
    model: Schema.NonEmptyString,
    response_format: Schema.optionalKey(
      Schema.Struct({ type: Schema.Literal("json_object") })
    ),
  })
);

const WireChoice = Schema.Struct({
  finish_reason: Schema.NonEmptyString,
  message: Schema.Struct({ content: Schema.String }),
});

const WireResponse = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.TupleWithRest(Schema.Tuple([WireChoice]), [WireChoice]),
    usage: Schema.optionalKey(
      Schema.Struct({
        completion_tokens: Schema.optionalKey(TokenCount),
        prompt_tokens: Schema.optionalKey(TokenCount),
      })
    ),
  })
);

const decodeJsonCompletion = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Unknown)
);

type Destination = Effect.Success<ReturnType<typeof resolveLoopback>>;

const post = (
  destination: Destination,
  ip: string,
  body: string,
  maxOutputBytes: number
) =>
  Effect.callback<Buffer | null, ModelAdapterError>((resume, signal) => {
    const reject = (error: ModelAdapterError) => resume(Effect.fail(error));
    const networkFailure = () => reject(modelAdapterError("network"));
    const send = destination.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      {
        // Use the checked address rather than re-resolving the host. A fresh
        // agent keeps connection reuse and ambient proxy configuration out.
        agent: false,
        headers: {
          "Content-Length": Buffer.byteLength(body),
          "Content-Type": "application/json",
          Host: destination.host,
        },
        hostname: ip,
        method: "POST",
        path: "/v1/chat/completions",
        port: destination.port,
        ...(destination.protocol === "https:" &&
        isIP(destination.hostname) === 0
          ? { servername: destination.hostname }
          : {}),
        signal,
      },
      (response) => {
        response.once("error", networkFailure);
        const status = response.statusCode ?? 0;
        // Native HTTP does not follow redirects. Treat every 3xx as a refusal.
        if (status < 200 || status >= 300) {
          reject(
            modelAdapterError(
              status >= 300 && status < 400 ? "policy-denied" : "http",
              status
            )
          );
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          if (chunk.length > maxOutputBytes - received) {
            reject(modelAdapterError("response-too-large"));
            response.destroy();
            return;
          }
          received += chunk.length;
          chunks.push(chunk);
        });
        response.once("end", () =>
          resume(Effect.succeed(Buffer.concat(chunks, received)))
        );
      }
    );
    request.once("error", (error) => {
      // Only retry a failed connect, never a request the server may have read.
      if ("syscall" in error && error.syscall === "connect") {
        resume(Effect.succeed(null));
      } else {
        networkFailure();
      }
    });
    request.end(body);
  });

const postLoopback = (
  destination: Destination,
  body: string,
  maxOutputBytes: number
) =>
  Effect.gen(function* () {
    for (const ip of destination.addresses) {
      const bytes = yield* post(destination, ip, body, maxOutputBytes);
      if (bytes !== null) {
        return bytes;
      }
    }
    return yield* modelAdapterError("network");
  });

export const makeOpenAiLoopbackAdapter = ({
  baseUrl,
  identity,
  limits,
  resolveAddresses,
}: LoopbackOptions): ModelAdapterService => {
  const capabilities: ModelCapabilities = {
    ...defaultCapabilities,
    ...limits,
    jsonMode: true,
  };
  return {
    capabilities,
    generate: checkedGenerate(capabilities, (request) =>
      Effect.gen(function* () {
        const body = yield* Schema.encodeEffect(WireRequest)({
          messages: request.messages,
          model: identity.modelId,
          ...(request.responseFormat === "json"
            ? { response_format: { type: "json_object" } }
            : {}),
          ...(request.maxTokens === undefined
            ? {}
            : { max_tokens: request.maxTokens }),
        }).pipe(Effect.mapError(() => modelAdapterError("invalid-request")));
        if (Buffer.byteLength(body) > capabilities.maxInputBytes) {
          return yield* modelAdapterError("invalid-request");
        }
        const destination = yield* resolveLoopback(baseUrl, resolveAddresses);
        const bytes = yield* postLoopback(
          destination,
          body,
          capabilities.maxOutputBytes
        );
        const text = yield* Effect.try({
          catch: () => modelAdapterError("malformed-response"),
          try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        });
        const response = yield* Schema.decodeEffect(WireResponse)(text).pipe(
          Effect.mapError(() => modelAdapterError("malformed-response"))
        );
        const [choice] = response.choices;
        if (request.responseFormat === "json") {
          yield* decodeJsonCompletion(choice.message.content).pipe(
            Effect.mapError(() => modelAdapterError("malformed-response"))
          );
        }
        const { finish_reason: finishReason } = choice;
        const usage =
          response.usage === undefined
            ? {}
            : {
                usage: {
                  ...(response.usage.prompt_tokens === undefined
                    ? {}
                    : { inputTokens: response.usage.prompt_tokens }),
                  ...(response.usage.completion_tokens === undefined
                    ? {}
                    : { outputTokens: response.usage.completion_tokens }),
                },
              };
        return {
          finishReason:
            finishReason === "stop" || finishReason === "length"
              ? finishReason
              : "other",
          identity,
          text: choice.message.content,
          ...usage,
        };
      })
    ),
    identity,
  };
};
