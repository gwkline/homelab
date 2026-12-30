import { readFile } from "node:fs/promises";

import { Option, Schema } from "effect";
import { expect } from "playwright/test";

const manifestSchema = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      file: Schema.String,
      isDynamicEntry: Schema.optional(Schema.Boolean),
    })
  )
);

export const readDynamicChunks = async () => {
  const text = await readFile(
    new URL("../../web/dist/.vite/manifest.json", import.meta.url),
    "utf-8"
  );
  const manifest = Option.getOrThrow(
    Schema.decodeUnknownOption(manifestSchema)(text)
  );
  return (source: string) => {
    const entry = manifest[source];
    expect(entry?.isDynamicEntry, source).toBe(true);
    return `/${entry?.file}`;
  };
};
