import { AlbumDetail, photosApi, PhotosProblem } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { load } from "./photos-load.ts";

export class OneAlbum extends Query.Service<OneAlbum>()("photos/OneAlbum", {
  args: { id: Schema.String },
  error: PhotosProblem,
  idleTimeToLive: "0 seconds",
  persist: false,
  staleTime: "1 minute",
  success: AlbumDetail,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ id }) =>
          load(
            client,
            `${photosApi}/albums/${encodeURIComponent(id)}`,
            AlbumDetail
          )
    )
  );
}
