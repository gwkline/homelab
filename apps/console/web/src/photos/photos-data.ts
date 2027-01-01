// The page's reads and its one write, all against the Console's Immich proxy.
// Nothing is persisted: photo metadata stays in memory.
import {
  PhotosOperations,
  PhotosProblem,
  photosOperationsPath,
} from "@homelab/api/photos";
import { Clock, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { ImmichStatus } from "./immich-status.ts";
import { OneAlbum } from "./one-album.ts";
import { PhotoAlbums } from "./photo-albums.ts";
import { PhotoAssets } from "./photo-assets.ts";
import { load } from "./photos-load.ts";
import { SetFavorite } from "./set-favorite.ts";

export class Operations extends Query.Service<Operations>()(
  "photos/Operations",
  {
    error: PhotosProblem,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "1 minute",
    staleTime: "0 seconds",
    success: Schema.Struct({ now: Schema.Int, reading: PhotosOperations }),
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        Effect.gen(function* () {
          const reading = yield* load(
            client,
            photosOperationsPath,
            PhotosOperations
          );
          const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          return { now, reading };
        })
    )
  );
}

export const PhotosServices = Layer.mergeAll(
  ImmichStatus.layer,
  PhotoAssets.layer,
  PhotoAlbums.layer,
  OneAlbum.layer,
  Operations.layer,
  SetFavorite.layer
).pipe(Layer.provide(FetchHttpClient.layer));
