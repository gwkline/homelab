import { AssetPage, photosApi, PhotosProblem } from "@homelab/api/photos";
import type { PhotoAsset } from "@homelab/api/photos";
import { Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { load } from "./photos-load.ts";

// An empty string means the filter is off.
const assetArgs = {
  album: Schema.String,
  favorite: Schema.Boolean,
  q: Schema.String,
};

export class PhotoAssets extends Query.InfiniteService<PhotoAssets>()(
  "photos/PhotoAssets",
  {
    args: assetArgs,
    cursor: Schema.String,
    error: PhotosProblem,
    idleTimeToLive: "0 seconds",
    items: (page: AssetPage) => page.items,
    key: (asset: PhotoAsset) => asset.id,
    next: (page: AssetPage) => Option.fromNullishOr(page.nextCursor),
    page: AssetPage,
    persist: false,
    staleTime: "1 minute",
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ album, favorite, q }, cursor) => {
          const search = new URLSearchParams({
            ...(album ? { album } : {}),
            ...(favorite ? { favorite: "true" } : {}),
            ...(q ? { q } : {}),
            ...(Option.isSome(cursor) ? { cursor: cursor.value } : {}),
          });
          return load(client, `${photosApi}/assets?${search}`, AssetPage);
        }
    )
  );
}
