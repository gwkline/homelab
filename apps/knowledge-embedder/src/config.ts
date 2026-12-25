import { Config, Context, Layer, Schema, SchemaTransformation } from "effect";

export interface EmbedderSettings {
  readonly maxBatch: number;
  readonly model: string;
  readonly modelDir: string;
  readonly port: number;
  readonly threads: number;
}

const defaults: EmbedderSettings = {
  maxBatch: 64,
  model: "BAAI/bge-small-en-v1.5",
  modelDir: "/app/model",
  port: 8080,
  threads: 4,
};

const positiveInt = (name: string, fallback: number) =>
  Config.schema(
    Schema.String.pipe(
      Schema.decodeTo(
        Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
        SchemaTransformation.transform({
          decode: (value) => value.trim() || String(fallback),
          encode: (value) => value,
        })
      )
    ),
    name
  ).pipe(Config.withDefault(fallback));

const settings = Config.all({
  maxBatch: positiveInt("KNOWLEDGE_EMBEDDER_MAX_BATCH", defaults.maxBatch),
  model: Config.String("KNOWLEDGE_EMBEDDER_MODEL").pipe(
    Config.withDefault(defaults.model)
  ),
  modelDir: Config.schema(
    Schema.NonEmptyString,
    "KNOWLEDGE_EMBEDDER_MODEL_DIR"
  ).pipe(Config.withDefault(defaults.modelDir)),
  // Kubernetes sets KNOWLEDGE_EMBEDDER_PORT to the Service's tcp:// URL.
  port: positiveInt("PORT", defaults.port),
  // Match the pod's CPU quota rather than ONNX Runtime's host CPU count.
  threads: positiveInt("KNOWLEDGE_EMBEDDER_THREADS", defaults.threads),
});

export class EmbedderConfig extends Context.Service<
  EmbedderConfig,
  EmbedderSettings
>()("knowledge-embedder/Config") {}

export const EmbedderConfigLive = Layer.effect(EmbedderConfig, settings);

export const EmbedderConfigTest = (overrides: Partial<EmbedderSettings> = {}) =>
  Layer.succeed(EmbedderConfig)({ ...defaults, ...overrides });
