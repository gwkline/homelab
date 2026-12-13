/**
 * The transformers.js feature-extraction pipeline as a scoped Effect service,
 * kept separate so the HTTP surface and its tests never need the model.
 *
 * bge-small-en-v1.5 pools the [CLS] token and L2-normalizes; inputs past the
 * model's 512-token limit are truncated by the tokenizer (verified: text
 * after the limit has no effect on the vector), and the chunker caps chunks
 * at 1200 chars, so real chunks sit well under the limit either way.
 */

import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { pipeline } from "@huggingface/transformers";
import { Context, Data, Effect, Layer, Schema } from "effect";
import type { Scope } from "effect";

// The model pin is part of the service, not a caller option: fp32 is the
// full-precision ONNX file (int8 quantization measurably degrades retrieval
// and the model is only 133 MiB), [CLS] is what bge-small was trained to
// pool, and normalize makes every vector directly comparable by cosine.
const MODEL_TASK = "feature-extraction";
const MODEL_DTYPE = "fp32";
const MODEL_POOLING = "cls";

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

// A batch must have work to do and every entry must be real text; an empty
// vector or a blank chunk is a caller bug, not a small input.
const EmbedInputs = Schema.Array(Schema.NonEmptyString).check(
  Schema.isMinLength(1)
);
const Embeddings = Schema.Array(Schema.Array(Schema.Number));

// One call, one vector per input, in order.
const EmbedderConfigSchema = Schema.Struct({
  modelDir: Schema.NonEmptyString,
  // onnxruntime defaults its thread pool to the machine's core count, and a
  // pool of spinning threads inside a small CPU quota starves the actual
  // matmuls. Threads equal to the pod's CPU limit keep the pool busy, not
  // spinning. A zero or fractional count is impossible, so it fails decoding
  // instead of being clamped.
  threads: Schema.optional(PositiveInt),
});
export type EmbedderConfig = typeof EmbedderConfigSchema.Type;

// The kinds callers act on: config is a deployment fault, load means the
// model is missing or unreadable, inference is a transient runtime failure,
// and decode means the model answered with something we cannot return.
const EmbedErrorKinds = Schema.Literals([
  "config",
  "load",
  "inference",
  "decode",
]);
export type EmbedErrorKind = typeof EmbedErrorKinds.Type;

export class EmbedError extends Data.TaggedError("EmbedError")<{
  readonly kind: EmbedErrorKind;
  readonly message: string;
}> {}

export const embedError = (kind: EmbedErrorKind, message: string): EmbedError =>
  new EmbedError({ kind, message });

export interface EmbedderService {
  readonly embed: (
    inputs: readonly string[]
  ) => Effect.Effect<readonly (readonly number[])[], EmbedError>;
}

// A function-style key keeps the file to one class: the tagged error is the
// only thing that needs a runtime prototype here.
export const Embedder = Context.Service<EmbedderService>("homelab/Embedder");

export const validateConfig = (
  input: unknown
): Effect.Effect<EmbedderConfig, EmbedError> =>
  Schema.decodeUnknownEffect(EmbedderConfigSchema)(input).pipe(
    Effect.mapError(() =>
      embedError("config", "the embedder configuration is invalid")
    )
  );

const loadExtractor = (
  config: EmbedderConfig
): Effect.Effect<FeatureExtractionPipeline, EmbedError> =>
  Effect.tryPromise({
    catch: () =>
      embedError(
        "load",
        `cannot load the embedding model from ${config.modelDir}`
      ),
    try: () =>
      pipeline(MODEL_TASK, config.modelDir, {
        dtype: MODEL_DTYPE,
        ...(config.threads === undefined
          ? {}
          : { session_options: { intraOpNumThreads: config.threads } }),
      }),
  });

const embedWith = (
  extractor: FeatureExtractionPipeline,
  inputs: readonly string[]
): Effect.Effect<readonly (readonly number[])[], EmbedError> =>
  Effect.gen(function* embedWithExtractor() {
    const decoded = yield* Schema.decodeUnknownEffect(EmbedInputs)(inputs).pipe(
      Effect.mapError(() =>
        embedError("config", "the embedding input is invalid")
      )
    );
    const output = yield* Effect.tryPromise({
      catch: () => embedError("inference", "the embedding model failed"),
      try: () =>
        extractor([...decoded], {
          normalize: true,
          pooling: MODEL_POOLING,
        }),
    });
    return yield* Schema.decodeUnknownEffect(Embeddings)(output.tolist()).pipe(
      Effect.mapError(() =>
        embedError("decode", "the embedding model returned an unexpected shape")
      ),
      Effect.filterOrFail(
        (vectors) => vectors.length === decoded.length,
        () =>
          embedError(
            "decode",
            "the embedding model returned a different number of vectors"
          )
      )
    );
  });

// The extractor is acquired when the layer is built and disposed with the
// layer's scope, so the ONNX session lives exactly as long as its consumer.
export const makeEmbedder = (
  config: EmbedderConfig
): Effect.Effect<EmbedderService, EmbedError, Scope.Scope> =>
  Effect.acquireRelease(loadExtractor(config), (extractor) =>
    Effect.promise(() => extractor.dispose()).pipe(
      Effect.catchCause(() => Effect.void)
    )
  ).pipe(
    Effect.map((extractor) => ({
      embed: (inputs: readonly string[]) => embedWith(extractor, inputs),
    }))
  );

export const EmbedderLive = (
  input: unknown
): Layer.Layer<EmbedderService, EmbedError> =>
  Layer.unwrap(
    validateConfig(input).pipe(
      Effect.map((config) => Layer.effect(Embedder, makeEmbedder(config)))
    )
  );

/** One call, one vector per input, in order. */
export type Embed = (inputs: string[]) => Promise<number[][]>;

// The pre-service entry point still used by the current HTTP server and its
// smoke test. It shares the loader and inference path above; the scoped
// service is the surface new code should build on.
export const createEmbed = async (
  modelDir: string,
  options: { threads?: number } = {}
): Promise<Embed> => {
  const config = await Effect.runPromise(
    validateConfig({ modelDir, threads: options.threads })
  );
  const extractor = await Effect.runPromise(loadExtractor(config));
  return async (inputs) => {
    const vectors = await Effect.runPromise(embedWith(extractor, inputs));
    return vectors.map((vector) => [...vector]);
  };
};
