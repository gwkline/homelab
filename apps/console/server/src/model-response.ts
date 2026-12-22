import { Effect, Schema, Stream } from "effect";

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

export const readModelResponse = (body: ReadableStream<Uint8Array>) =>
  Effect.flatMap(
    Stream.runFoldEffect(
      Stream.fromReadableStream({
        evaluate: () => body,
        onError: () => null,
      }),
      () => ({ bytes: 0, chunks: new Array<Uint8Array>() }),
      (state, chunk) => {
        state.bytes += chunk.byteLength;
        if (state.bytes > 65_536) {
          return Effect.fail(null);
        }
        state.chunks.push(chunk);
        return Effect.succeed(state);
      }
    ),
    ({ bytes, chunks }) => {
      const payload = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) {
        payload.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const result = decodeJson(new TextDecoder().decode(payload));
      return result._tag === "Some"
        ? Effect.succeed(result.value)
        : Effect.fail(null);
    }
  );
