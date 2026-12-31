import { createServer } from "node:http";
import type { RequestListener } from "node:http";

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

// A plain watch stays open and says nothing, for a script that is about the
// WatchList alone.
const holdingPlainWatch =
  (scripted: RequestListener): RequestListener =>
  (request, response) => {
    const url = request.url ?? "";
    if (url.includes("watch=true") && !url.includes("sendInitialEvents=true")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.flushHeaders();
      return;
    }
    scripted(request, response);
  };

export const createHoldingServer = (scripted: RequestListener) =>
  createServer(holdingPlainWatch(scripted));
