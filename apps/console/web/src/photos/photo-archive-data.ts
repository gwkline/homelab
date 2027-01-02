import {
  photosApi,
  PhotosProblem,
  TimeBucketsResponse,
} from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Mount, Query } from "effect/ui";

import { monthArgs } from "./photo-month-request.ts";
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
  "RequestPhotoMonth",
  { args: monthArgs },
  (_node: HTMLElement, args) => Effect.succeed(Message.MonthRequested(args))
);
