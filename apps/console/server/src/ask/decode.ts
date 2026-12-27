import { Effect, Schema } from "effect";

const ModelReply = Schema.Struct({
  answer: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  citations: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
  proposal: Schema.NullOr(Schema.String),
});
export type ModelReply = typeof ModelReply.Type;

const SearchCall = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  tool: Schema.Literal("search_knowledge"),
});

const Envelope = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })
  ),
});

const decodeEnvelope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Envelope)
);
const decodeReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Union([ModelReply, SearchCall]))
);

export const decodeCompletion = (text: string) =>
  decodeEnvelope(text).pipe(
    Effect.map(({ choices: [choice] }) => choice?.message.content ?? null)
  );

export const decodeModelReply = (text: string) =>
  decodeCompletion(text).pipe(
    Effect.flatMap((content) =>
      content === null ? Effect.succeed(null) : decodeReply(content)
    )
  );
