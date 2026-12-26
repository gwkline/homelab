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
import { Context, Data, Effect, Fiber, Layer, Ref, Schema } from "effect";
import type { Scope } from "effect";

import { EmbedderConfig } from "./config.ts";
import type { EmbedderSettings } from "./config.ts";

// The model pin is part of the service, not a caller option: fp32 is the
// full-precision ONNX file (int8 quantization measurably degrades retrieval
// and the model is only 133 MiB), [CLS] is what bge-small was trained to
// pool, and normalize makes every vector directly comparable by cosine.
const MODEL_TASK = "feature-extraction";
const MODEL_DTYPE = "fp32";
const MODEL_POOLING = "cls";

// A batch must have work to do and every entry must be real text; an empty
// vector or a blank chunk is a caller bug, not a small input.
const EmbedInputs = Schema.Array(Schema.NonEmptyString).check(
  Schema.isMinLength(1)
);
const Embeddings = Schema.Array(Schema.Array(Schema.Number));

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

export type Embed = (
  inputs: readonly string[]
) => Effect.Effect<readonly (readonly number[])[], EmbedError>;

export interface EmbedderService {
  readonly awaitReady: Effect.Effect<void, EmbedError>;
  readonly embed: Embed;
  readonly isReady: Effect.Effect<boolean>;
}

export const Embedder = Context.Service<EmbedderService>("homelab/Embedder");

const loadExtractor = ({
  modelDir,
  threads,
}: EmbedderSettings): Effect.Effect<FeatureExtractionPipeline, EmbedError> =>
  modelDir === ""
    ? Effect.fail(embedError("config", "the embedder configuration is invalid"))
    : Effect.tryPromise({
        catch: () =>
          embedError(
            "load",
            `cannot load the embedding model from ${modelDir}`
          ),
        try: async () => {
          const { pipeline } = await import("@huggingface/transformers");
          return pipeline(MODEL_TASK, modelDir, {
            dtype: MODEL_DTYPE,
            session_options: { intraOpNumThreads: threads },
          });
        },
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

const loadModel = (
  config: EmbedderSettings
): Effect.Effect<Embed, EmbedError, Scope.Scope> =>
  Effect.acquireRelease(loadExtractor(config), (extractor) =>
    Effect.promise(() => extractor.dispose()).pipe(
      Effect.catchCause(() => Effect.void)
    )
  ).pipe(
    Effect.map(
      (extractor) => (inputs: readonly string[]) => embedWith(extractor, inputs)
    )
  );

export const embedderLayer = <R>(load: Effect.Effect<Embed, EmbedError, R>) =>
  Layer.effect(
    Embedder,
    Effect.gen(function* startModel() {
      const current = yield* Ref.make<Embed | null>(null);
      // HTTP liveness remains available while the scoped loader runs.
      const loading = yield* Effect.forkScoped(
        load.pipe(Effect.tap((embed) => Ref.set(current, embed)))
      );
      return {
        awaitReady: Fiber.join(loading).pipe(Effect.asVoid),
        embed: (inputs) =>
          Ref.get(current).pipe(
            Effect.flatMap((embed) =>
              embed === null
                ? Effect.fail(embedError("load", "model is still loading"))
                : embed(inputs)
            )
          ),
        isReady: Ref.get(current).pipe(Effect.map((embed) => embed !== null)),
      };
    })
  );

export const EmbedderLive = embedderLayer(
  EmbedderConfig.pipe(Effect.flatMap(loadModel))
);
