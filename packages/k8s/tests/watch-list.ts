// What a WatchList-capable API server sends ahead of its live lines: the
// list's items as additions, then the bookmark that ends them.
import { Option, Schema } from "effect";

import { ListJson } from "../src/decode.ts";

const listJson = Schema.decodeOption(Schema.fromJsonString(ListJson));
const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const END_LINE = lineJson({
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      resourceVersion: "1",
    },
  },
  type: "BOOKMARK",
});

// A body that is not a list never finishes its initial events.
export const initialLines = (list: string): readonly string[] =>
  Option.match(listJson(list), {
    onNone: () => [],
    onSome: ({ items }) => [
      ...items.map((object) => lineJson({ object, type: "ADDED" })),
      END_LINE,
    ],
  });
