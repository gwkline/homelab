// The browser's view of the Console's Immich proxy. Only the fields the page
// shows cross this boundary; paths, checksums and account details stay on the
// server.
import { Schema } from "effect";

export const PhotoAsset = Schema.Struct({
  camera: Schema.NullOr(Schema.String),
  canPreviewOriginal: Schema.optional(Schema.Boolean),
  description: Schema.NullOr(Schema.String),
  durationMs: Schema.NullOr(Schema.Finite),
  exposure: Schema.NullOr(Schema.String),
  favorite: Schema.Boolean,
  height: Schema.NullOr(Schema.Finite),
  id: Schema.String,
  isEdited: Schema.optional(Schema.Boolean),
  name: Schema.String,
  // Immich lets only a photo's owner change it, and lists other people's too.
  owned: Schema.Boolean,
  place: Schema.NullOr(Schema.String),
  sizeBytes: Schema.NullOr(Schema.Finite),
  // Capture time on the camera's own clock, so grouping never shifts days.
  takenAt: Schema.String,
  thumbhash: Schema.NullOr(Schema.String),
  type: Schema.Literals(["image", "video", "other"]),
  width: Schema.NullOr(Schema.Finite),
});
export type PhotoAsset = typeof PhotoAsset.Type;

export const PhotoAlbum = Schema.Struct({
  count: Schema.Finite,
  coverId: Schema.NullOr(Schema.String),
  description: Schema.String,
  endDate: Schema.NullOr(Schema.String),
  id: Schema.String,
  name: Schema.String,
  startDate: Schema.NullOr(Schema.String),
});
export type PhotoAlbum = typeof PhotoAlbum.Type;

// "denied" is the browser's reading of a 403; the server sends no body for it.
export const PhotosProblem = Schema.Struct({
  state: Schema.Literals([
    "denied",
    "not-found",
    "rejected",
    "unconfigured",
    "unreachable",
  ]),
});
export type PhotosProblem = typeof PhotosProblem.Type;

export const PhotosStatus = Schema.Struct({
  state: Schema.Literals([
    "denied",
    "ready",
    "rejected",
    "unconfigured",
    "unreachable",
  ]),
  // The tailnet label for the Immich link; null unless the link is enabled.
  tailnet: Schema.NullOr(Schema.String),
});
export type PhotosStatus = typeof PhotosStatus.Type;

export const AssetPage = Schema.Struct({
  items: Schema.Array(PhotoAsset),
  nextCursor: Schema.NullOr(Schema.String),
  state: Schema.Literal("ready"),
});
export type AssetPage = typeof AssetPage.Type;

export const TimeBucket = Schema.Struct({
  count: Schema.Finite,
  timeBucket: Schema.String,
});

export const TimeBucketsResponse = Schema.Struct({
  buckets: Schema.Array(TimeBucket),
  skippedBuckets: Schema.optionalKey(Schema.Natural),
  state: Schema.Literal("ready"),
});

export const BucketAsset = Schema.Struct({
  durationMs: Schema.NullOr(Schema.Finite),
  favorite: Schema.Boolean,
  id: Schema.String,
  owned: Schema.Boolean,
  place: Schema.NullOr(Schema.String),
  ratio: Schema.Finite,
  takenAt: Schema.String,
  thumbhash: Schema.NullOr(Schema.String),
  type: Schema.Literals(["image", "video", "other"]),
});
export type BucketAsset = typeof BucketAsset.Type;

export const TimeBucketAssetsResponse = Schema.Struct({
  items: Schema.Array(BucketAsset),
  state: Schema.Literal("ready"),
  timeBucket: Schema.String,
});

export const AlbumList = Schema.Struct({
  albums: Schema.Array(PhotoAlbum),
  state: Schema.Literal("ready"),
});

export const AlbumDetail = Schema.Struct({
  album: PhotoAlbum,
  state: Schema.Literal("ready"),
});

export const FavoriteRequest = Schema.Struct({ favorite: Schema.Boolean });
export const FavoriteResult = Schema.Struct({
  favorite: Schema.Boolean,
  state: Schema.Literal("ready"),
});

export const photosApi = "/api/photos/immich";

export type PhotoRendition = "original" | "preview" | "thumbnail" | "video";

export const mediaPath = (id: string, rendition: PhotoRendition) =>
  `${photosApi}/assets/${encodeURIComponent(id)}/${rendition}`;
