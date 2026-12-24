import { EmailInput, EmailPrediction } from "@homelab/api/models";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { callerAuth, callerFrom } from "./auth/caller.ts";
import { ModelInference } from "./model-inference.ts";

const endpoint = "/api/tools/classify-email";
const toolInput = Schema.Struct({
  body_preview: EmailInput.fields.snippet,
  sender: EmailInput.fields.from,
  subject: EmailInput.fields.subject,
});
const decodeInput = Schema.decodeUnknownEffect(toolInput);
const jsonSchema = (schema: Schema.Constraint) => {
  const { definitions, schema: root } = Schema.toJsonSchemaDocument(schema);
  return { ...root, $defs: definitions };
};
const manifest = {
  tools: [
    {
      description:
        "Predict whether an email should be archived, marked read, or answered.",
      endpoint,
      inputSchema: jsonSchema(toolInput),
      method: "POST",
      name: "classify_email",
      outputSchema: jsonSchema(EmailPrediction),
    },
  ],
};

export const toolRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const { classify } = yield* ModelInference;
    return HttpRouter.use(
      Effect.fnUntraced(function* (router) {
        yield* router.add("GET", "/api/tools", (request) =>
          callerFrom(auth, request.headers).pipe(
            Effect.as(HttpServerResponse.jsonUnsafe(manifest)),
            Effect.catchTag("Unauthorized", () =>
              Effect.succeed(HttpServerResponse.empty({ status: 403 }))
            )
          )
        );
        yield* router.add("POST", endpoint, (request) =>
          Effect.gen(function* () {
            const caller = yield* Effect.result(
              callerFrom(auth, request.headers)
            );
            if (caller._tag === "Failure") {
              return HttpServerResponse.empty({ status: 403 });
            }
            const input = yield* request.json.pipe(
              Effect.provideService(
                HttpServerRequest.MaxBodySize,
                ByteSize.kibibytes(32)
              ),
              Effect.flatMap(decodeInput),
              Effect.result
            );
            if (input._tag === "Failure") {
              return HttpServerResponse.jsonUnsafe(
                { error: "invalid_input" },
                { status: 400 }
              );
            }
            const { body_preview, sender, subject } = input.success;
            const result = yield* classify({
              from: sender,
              snippet: body_preview,
              subject,
            });
            return result._tag === "available"
              ? HttpServerResponse.jsonUnsafe(result.prediction)
              : HttpServerResponse.jsonUnsafe(
                  { error: result._tag },
                  { status: 503 }
                );
          })
        );
      })
    );
  })
);
