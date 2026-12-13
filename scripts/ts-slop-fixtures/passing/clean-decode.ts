// The clean counterpart to no-json-parse and no-sync-decode: raw JSON
// decoded in the error channel, in the boundary file this name is.
import type { Effect } from "effect";
import { Schema } from "effect";

export const read = (text: string): Effect.Effect<string, string> =>
  Schema.decodeUnknownEffect(Schema.String)(
    // slop: this file's whole job is the JSON boundary
    JSON.parse(text)
  );
