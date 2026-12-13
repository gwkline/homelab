import { Schema } from "effect";

const manifestChunk = Schema.Struct({
  file: Schema.String,
  imports: Schema.optional(Schema.Array(Schema.String)),
});

const bundleManifest = Schema.Record(Schema.String, manifestChunk);

export type BundleManifest = typeof bundleManifest.Type;

export const decodeBundleManifest = (text: string) =>
  Schema.decodeEffect(Schema.fromJsonString(bundleManifest))(text);

export const decodeBundleManifestSync = Schema.decodeUnknownSync(
  Schema.fromJsonString(bundleManifest)
);
