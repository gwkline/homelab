// One page of the library, newest first, through Immich's metadata search.
import type { AssetPage } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { photoAsset, SearchResponse } from "./immich-decode.ts";
import { me, readJson } from "./immich-upstream.ts";
import type { ImmichConnection } from "./immich-upstream.ts";

const pageSize = 100;

export const AssetQuery = Schema.Struct({
  album: Schema.optional(Schema.String.check(Schema.isUUID())),
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  favorite: Schema.optional(Schema.Literal("true")),
  q: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});

// The structured search shape: Immich pages only this one by cursor, rejects
// it when mixed with the older flat fields, and includes trash unless told not.
// Immich matches names with ILIKE, where these would otherwise be wildcards.
const literal = (text: string) => text.replaceAll(/[\\%_]/gu, "\\$&");

const searchFilter = (query: typeof AssetQuery.Type) => ({
  trashedAt: { eq: null },
  ...(query.q ? { originalFileName: { like: literal(query.q) } } : {}),
  ...(query.favorite ? { isFavorite: { eq: true } } : {}),
  // An album shows all of its members; elsewhere archived and hidden
  // items stay out, as they do in Immich's own timeline.
  ...(query.album
    ? { albumIds: { any: [query.album] } }
    : { visibility: { eq: "timeline" } }),
});

const search = (immich: ImmichConnection, query: typeof AssetQuery.Type) =>
  readJson(
    immich,
    HttpClientRequest.post("/search/metadata").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        filter: searchFilter(query),
        // The order the grid groups days in, so the viewer steps through it.
        orderBy: { direction: "desc", field: "localDateTime" },
        size: pageSize,
        withExif: true,
        ...(query.cursor ? { cursor: query.cursor } : {}),
      })
    ),
    SearchResponse
  );

export const assetPage = (
  immich: ImmichConnection,
  query: typeof AssetQuery.Type
) =>
  Effect.all([search(immich, query), me(immich)], { concurrency: 2 }).pipe(
    Effect.map(
      ([{ assets: page }, user]) =>
        ({
          items: page.items.map((asset) => photoAsset(asset, user)),
          nextCursor: page.nextCursor,
          state: "ready",
        }) satisfies AssetPage
    )
  );
