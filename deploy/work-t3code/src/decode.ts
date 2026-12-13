import { Effect, Schema } from "effect";

import { MigrationConfigSchema, MigrationModes } from "./config.ts";
import type { MigrationConfig as Config } from "./config.ts";
import { migrationError } from "./errors.ts";
import type { MigrationError } from "./errors.ts";

// The only place the private JSON config crosses from text into a typed value.
// Schema.fromJsonString keeps JSON parsing on the schema's own decoder, so a
// malformed file is a config error instead of a thrown parse exception.
const ConfigFromJson = Schema.fromJsonString(MigrationConfigSchema);
const decodeConfigText = Schema.decodeUnknownEffect(ConfigFromJson);

export const parseConfig = (
  text: string
): Effect.Effect<Config, MigrationError> =>
  decodeConfigText(text).pipe(
    Effect.mapError(() =>
      migrationError("config", "the private config is not valid JSON")
    )
  );

// The success receipt is written only after the copy passed every check. It is
// encoded through Schema for the same reason the config is decoded that way:
// JSON never touches a hand-rolled parser or serializer inside the effect.
export const ReceiptSchema = Schema.Struct({
  final_verification_required: Schema.Boolean,
  mode: MigrationModes,
  ok: Schema.Boolean,
  verified_uuid: Schema.String,
  volumes: Schema.Natural,
});
export type Receipt = typeof ReceiptSchema.Type;

const ReceiptFromJson = Schema.fromJsonString(ReceiptSchema);
const encodeReceiptText = Schema.encodeEffect(ReceiptFromJson);

export const encodeReceipt = (
  receipt: Receipt
): Effect.Effect<string, MigrationError> =>
  encodeReceiptText(receipt).pipe(
    Effect.mapError(() =>
      migrationError("config", "the receipt could not be encoded")
    )
  );
