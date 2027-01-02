import { FavoriteResult, photosApi } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Command } from "effect/ui";

import { PhotoBuckets } from "./photo-archive-data.ts";
import { PhotoAssets } from "./photo-assets.ts";
import { Message } from "./photos-message.ts";

export class SetFavorite extends Command.Service<SetFavorite>()(
  "photos/SetFavorite",
  {
    args: { favorite: Schema.Boolean, id: Schema.String },
    error: Schema.Boolean,
    invalidates: () => [PhotoAssets, PhotoBuckets],
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ favorite, id }) =>
          client
            .execute(
              HttpClientRequest.put(
                `${photosApi}/assets/${encodeURIComponent(id)}/favorite`
              ).pipe(HttpClientRequest.bodyJsonUnsafe({ favorite }))
            )
            .pipe(
              Effect.flatMap((response) =>
                response.status === 403
                  ? Effect.fail(true)
                  : HttpClientResponse.filterStatusOk(response).pipe(
                      Effect.flatMap(
                        HttpClientResponse.schemaBodyJson(FavoriteResult)
                      ),
                      Effect.mapError(() => false),
                      Effect.map((result) =>
                        Message.SavedFavorite({ favorite: result.favorite, id })
                      )
                    )
              ),
              Effect.mapError((error) => error === true),
              Effect.timeoutOrElse({
                duration: "15 seconds",
                orElse: () => Effect.fail(false),
              })
            )
    )
  );
}
