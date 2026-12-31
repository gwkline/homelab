// The page's reads and its one write, all against the Console's Immich proxy.
// Nothing is persisted: photo metadata stays in memory.
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { ArchivePhoto } from "./archive-photo.ts";
import { ImmichStatus } from "./immich-status.ts";
import { OneAlbum } from "./one-album.ts";
import { PhotoAlbums } from "./photo-albums.ts";
import { PhotoBuckets } from "./photo-archive-data.ts";
import { PhotoAssets } from "./photo-assets.ts";
import { LoadPhotoMonth } from "./photo-month-request.ts";
import { SetFavorite } from "./set-favorite.ts";

export const PhotosServices = Layer.mergeAll(
  ArchivePhoto.layer,
  ImmichStatus.layer,
  LoadPhotoMonth.layer,
  PhotoAssets.layer,
  PhotoBuckets.layer,
  PhotoAlbums.layer,
  OneAlbum.layer,
  SetFavorite.layer
).pipe(Layer.provideMerge(FetchHttpClient.layer));
