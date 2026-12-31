import type {
  TimeBucketAssetsResponse,
  TimeBucketsResponse,
} from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpServerRequest } from "effect/http";

import {
  Asset,
  ImmichTimeBucket,
  ImmichTimeBucketAssets,
  isDisplayMonth,
  MonthBucket,
  photoAsset,
  photoBucketAssets,
} from "./immich-decode.ts";
import { me, readJson } from "./immich-upstream.ts";
import type { ImmichConnection } from "./immich-upstream.ts";

const TimelineQuery = Schema.Struct({
  album: Schema.optional(Schema.String.check(Schema.isUUID())),
  favorite: Schema.optional(Schema.Literal("true")),
});
const BucketQuery = Schema.Struct({
  ...TimelineQuery.fields,
  timeBucket: MonthBucket,
});

const timelineParams = (query: typeof TimelineQuery.Type) => ({
  isTrashed: "false",
  ...(query.album ? { albumId: query.album } : { visibility: "timeline" }),
  ...(query.favorite ? { isFavorite: "true" } : {}),
});

export const assetDetail = (immich: ImmichConnection, id: string) =>
  Effect.all(
    [
      readJson(immich, HttpClientRequest.get(`/assets/${id}`), Asset),
      me(immich),
    ],
    { concurrency: 2 }
  ).pipe(Effect.map(([asset, user]) => photoAsset(asset, user)));

export const timeBuckets = Effect.fnUntraced(function* (
  immich: ImmichConnection
) {
  const query = yield* HttpServerRequest.schemaSearchParams(TimelineQuery);
  const buckets = yield* readJson(
    immich,
    HttpClientRequest.get("/timeline/buckets").pipe(
      HttpClientRequest.setUrlParams(timelineParams(query))
    ),
    Schema.Array(ImmichTimeBucket)
  );
  const displayBuckets = buckets.filter(({ timeBucket }) =>
    isDisplayMonth(timeBucket)
  );
  return {
    buckets: displayBuckets,
    skippedBuckets: buckets.length - displayBuckets.length,
    state: "ready",
  } satisfies typeof TimeBucketsResponse.Type;
});

export const timeBucket = Effect.fnUntraced(function* (
  immich: ImmichConnection
) {
  const query = yield* HttpServerRequest.schemaSearchParams(BucketQuery);
  const [columnar, user] = yield* Effect.all(
    [
      readJson(
        immich,
        HttpClientRequest.get("/timeline/bucket").pipe(
          HttpClientRequest.setUrlParams({
            ...timelineParams(query),
            timeBucket: `${query.timeBucket}T00:00:00.000Z`,
          })
        ),
        ImmichTimeBucketAssets
      ),
      me(immich),
    ],
    { concurrency: 2 }
  );
  const items = yield* photoBucketAssets(columnar, user);
  return {
    items,
    state: "ready",
    timeBucket: query.timeBucket,
  } satisfies typeof TimeBucketAssetsResponse.Type;
});
