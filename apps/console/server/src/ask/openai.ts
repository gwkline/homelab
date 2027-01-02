import { Effect, Schema } from "effect";

import { ModelReply as ModelReplySchema } from "./decode.ts";
import type { ModelReply } from "./decode.ts";

const ToolCall = Schema.Struct({
  function: Schema.Struct({
    arguments: Schema.Union([Schema.String, Schema.Unknown]),
    name: Schema.String,
  }),
  id: Schema.optional(Schema.String),
});

const CompletionMessage = Schema.Struct({
  content: Schema.optional(Schema.NullOr(Schema.String)),
  tool_calls: Schema.optional(Schema.Array(ToolCall)),
});

const Completion = Schema.Struct({
  choices: Schema.Array(Schema.Struct({ message: CompletionMessage })),
});

const decodeCompletion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Completion)
);
const decodeReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ModelReplySchema)
);
const decodeLegacySearch = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      query: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(500)
      ),
      tool: Schema.Literal("search_knowledge"),
    })
  )
);
const decodeArgs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const encodeArgs = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export interface ParsedToolCall {
  readonly arguments: unknown;
  readonly id: string;
  readonly name: string;
}

export type ModelTurn =
  | { readonly _tag: "answer"; readonly reply: ModelReply }
  | { readonly _tag: "tools"; readonly calls: readonly ParsedToolCall[] }
  | { readonly _tag: "invalid" };

const parseArguments = (raw: unknown): Effect.Effect<unknown> => {
  if (typeof raw !== "string") {
    return Effect.succeed(raw);
  }
  const trimmed = raw.trim();
  return trimmed === ""
    ? Effect.succeed({})
    : decodeArgs(trimmed).pipe(Effect.orElseSucceed(() => null));
};

export const parseCompletion = (text: string): Effect.Effect<ModelTurn> =>
  Effect.gen(function* () {
    const decoded = yield* decodeCompletion(text).pipe(
      Effect.orElseSucceed(() => null)
    );
    const choice = decoded?.choices[0];
    if (!choice) {
      return { _tag: "invalid" };
    }
    const { content, tool_calls: toolCalls } = choice.message;
    if (toolCalls && toolCalls.length > 0) {
      const calls = yield* Effect.forEach(toolCalls, (call, index) =>
        parseArguments(call.function.arguments).pipe(
          Effect.map((args) => ({
            arguments: args,
            id: call.id?.trim() || `call_${index + 1}`,
            name: call.function.name,
          }))
        )
      );
      return { _tag: "tools", calls };
    }
    const body = content?.trim() ?? "";
    if (body === "") {
      return { _tag: "invalid" };
    }
    const reply = yield* decodeReply(body).pipe(
      Effect.orElseSucceed(() => null)
    );
    if (reply) {
      return { _tag: "answer", reply };
    }
    const legacy = yield* decodeLegacySearch(body).pipe(
      Effect.orElseSucceed(() => null)
    );
    return legacy
      ? {
          _tag: "tools",
          calls: [
            {
              arguments: { query: legacy.query },
              id: "legacy_search_knowledge",
              name: "search_knowledge",
            },
          ],
        }
      : { _tag: "invalid" };
  });

export const encodeToolArguments = (value: unknown) =>
  encodeArgs(value).pipe(Effect.orElseSucceed(() => "{}"));
