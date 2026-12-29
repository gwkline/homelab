import { AlbumList, photosApi, PhotosProblem } from "@homelab/api/photos";
import { Effect } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { load } from "./photos-load.ts";

export class PhotoAlbums extends Query.Service<PhotoAlbums>()(
  "photos/PhotoAlbums",
  {
    error: PhotosProblem,
    idleTimeToLive: "0 seconds",
    persist: false,
    staleTime: "1 minute",
    success: AlbumList,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () => load(client, `${photosApi}/albums`, AlbumList)
    )
  );
}
