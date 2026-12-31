// What a WatchList-capable API server sends ahead of its live lines: the
// list's items as additions, then the bookmark that ends them.
import { Schema } from "effect";

import { ListJson } from "../src/decode.ts";

const listJson = Schema.decodeSync(Schema.fromJsonString(ListJson));
const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const END_LINE = lineJson({
  object: {
    metadata: { annotations: { "k8s.io/initial-events-end": "true" } },
  },
  type: "BOOKMARK",
});

export const initialLines = (list: string): readonly string[] => [
  ...listJson(list).items.map((object) => lineJson({ object, type: "ADDED" })),
  END_LINE,
];
