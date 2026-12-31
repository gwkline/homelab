import {
  photosApi,
  PhotosProblem,
  TimeBucketAssetsResponse,
  TimeBucketsResponse,
} from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Mount, Query } from "effect/ui";

import { load } from "./photos-load.ts";
import { Message } from "./photos-message.ts";

const filters = { album: Schema.String, favorite: Schema.Boolean };

export const archiveScope = (search: {
  readonly album?: string | undefined;
  readonly favorite?: string | undefined;
  readonly q?: string | undefined;
}) =>
  new URLSearchParams({
    ...(search.album ? { album: search.album } : {}),
    ...(search.favorite === "true" ? { favorite: "true" } : {}),
    ...(search.q?.trim() ? { q: search.q.trim() } : {}),
  }).toString();

const bucketParams = ({
  album,
  favorite,
}: {
  readonly album: string;
  readonly favorite: boolean;
}) =>
  archiveScope({
    ...(album ? { album } : {}),
    ...(favorite ? { favorite: "true" } : {}),
  });

export class PhotoBuckets extends Query.Service<PhotoBuckets>()(
  "photos/Buckets",
  {
    args: filters,
    error: PhotosProblem,
    idleTimeToLive: "0 seconds",
    persist: false,
    staleTime: "1 minute",
    success: TimeBucketsResponse,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => (args) =>
        load(
          client,
          `${photosApi}/buckets?${bucketParams(args)}`,
          TimeBucketsResponse
        )
    )
  );
}

export const hydrateMonth = Mount.make(
  "HydratePhotoMonth",
  {
    args: {
      retry: Schema.Finite,
      scope: Schema.String,
      timeBucket: Schema.String,
    },
  },
  (_node: HTMLElement, { retry, scope, timeBucket }) =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const params = new URLSearchParams(scope);
      params.set("timeBucket", timeBucket);
      return yield* load(
        client,
        `${photosApi}/bucket?${params}`,
        TimeBucketAssetsResponse
      ).pipe(
        Effect.match({
          onFailure: ({ state }) =>
            state === "denied"
              ? Message.AccessDenied()
              : Message.MonthLoaded({ items: null, retry, scope, timeBucket }),
          onSuccess: ({ items }) =>
            Message.MonthLoaded({ items, retry, scope, timeBucket }),
        })
      );
    })
);
