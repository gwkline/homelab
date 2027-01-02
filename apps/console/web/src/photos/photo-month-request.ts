import { photosApi, TimeBucketAssetsResponse } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command } from "effect/ui";

import { load } from "./photos-load.ts";
import { Message } from "./photos-message.ts";

export const monthArgs = {
  retry: Schema.Finite,
  scope: Schema.String,
  timeBucket: Schema.String,
};

export class LoadPhotoMonth extends Command.Service<LoadPhotoMonth>()(
  "photos/LoadPhotoMonth",
  { args: monthArgs, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (client) => (args) => {
      const params = new URLSearchParams(args.scope);
      params.set("timeBucket", args.timeBucket);
      return load(
        client,
        `${photosApi}/bucket?${params}`,
        TimeBucketAssetsResponse
      ).pipe(
        Effect.match({
          onFailure: ({ state }) =>
            state === "denied"
              ? Message.AccessDenied()
              : Message.MonthLoaded({ ...args, items: null }),
          onSuccess: ({ items }) => Message.MonthLoaded({ ...args, items }),
        })
      );
    })
  );
}
