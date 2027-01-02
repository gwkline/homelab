import { PhotoAsset, photosApi, PhotosProblem } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { load } from "./photos-load.ts";

export class ArchivePhoto extends Query.Service<ArchivePhoto>()(
  "photos/ArchivePhoto",
  {
    args: { id: Schema.String },
    error: PhotosProblem,
    idleTimeToLive: "0 seconds",
    persist: false,
    staleTime: "0 seconds",
    success: PhotoAsset,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ id }) =>
          load(
            client,
            `${photosApi}/assets/${encodeURIComponent(id)}`,
            PhotoAsset
          )
    )
  );
}
