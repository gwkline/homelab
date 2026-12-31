import { BucketAsset, PhotoAsset } from "@homelab/api/photos";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { ArchiveFocus, Viewport } from "./photos-archive.ts";
import { ZoomLevel } from "./photos-layout.ts";

export const Message = UiSchema.TaggedEnum({
  AccessDenied: {},
  ArchiveChanged: { scope: Schema.String },
  ArchiveMoved: { atBottom: Schema.Boolean, viewport: Viewport },
  ClosedViewer: {},
  FailedFavorite: {},
  LoadedMore: {},
  MonthLoaded: {
    items: Schema.NullOr(Schema.Array(BucketAsset)),
    retry: Schema.Finite,
    scope: Schema.String,
    timeBucket: Schema.String,
  },
  MonthRequested: {
    retry: Schema.Finite,
    scope: Schema.String,
    timeBucket: Schema.String,
  },
  MonthRetried: { timeBucket: Schema.String },
  OpenedBucketPhoto: {
    asset: BucketAsset,
    index: Schema.Finite,
    timeBucket: Schema.String,
  },
  OpenedPhoto: { asset: PhotoAsset, index: Schema.Finite },
  SavedFavorite: { favorite: Schema.Boolean, id: Schema.String },
  Scrubbed: { jump: Schema.NullOr(Schema.String) },
  Stepped: { delta: Schema.Literals([-1, 1]) },
  ToggledFavorite: {},
  ToggledFavorites: {},
  UpdatedSearch: { value: Schema.String },
  Zoomed: {
    end: Schema.optional(Schema.Boolean),
    focus: ArchiveFocus,
    jump: Schema.NullOr(Schema.String),
    offset: Schema.optional(Schema.Finite),
    zoom: ZoomLevel,
  },
});
