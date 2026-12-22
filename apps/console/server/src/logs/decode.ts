import { Schema } from "effect";

const LokiResponse = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        stream: Schema.Struct({
          container: Schema.optional(Schema.String),
          namespace: Schema.optional(Schema.String),
          pod: Schema.optional(Schema.String),
          workload: Schema.optional(Schema.String),
        }),
        values: Schema.Array(
          Schema.Tuple([
            Schema.String.check(Schema.isPattern(/^\d{1,19}$/u)),
            Schema.String,
          ])
        ),
      })
    ),
    resultType: Schema.Literal("streams"),
  }),
  status: Schema.Literal("success"),
});
export type LokiResponse = typeof LokiResponse.Type;

export const decodeResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LokiResponse)
);
