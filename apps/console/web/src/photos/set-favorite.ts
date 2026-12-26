import { FavoriteResult, photosApi } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Command } from "effect/ui";

import { PhotoAssets } from "./photo-assets.ts";
import { Message } from "./photos-message.ts";

export class SetFavorite extends Command.Service<SetFavorite>()(
  "photos/SetFavorite",
  {
    args: { favorite: Schema.Boolean, id: Schema.String },
    invalidates: () => [PhotoAssets],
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
              Effect.flatMap(HttpClientResponse.filterStatusOk),
              Effect.flatMap(HttpClientResponse.schemaBodyJson(FavoriteResult)),
              Effect.timeout("15 seconds"),
              Effect.match({
                onFailure: () => Message.FailedFavorite(),
                onSuccess: (result) =>
                  Message.SavedFavorite({ favorite: result.favorite, id }),
              })
            )
    )
  );
}
