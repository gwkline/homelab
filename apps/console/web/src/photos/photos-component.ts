import { PhotoAsset } from "@homelab/api/photos";
import type { PhotosProblem } from "@homelab/api/photos";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { ArchivePhoto } from "./archive-photo.ts";
import { ImmichStatus } from "./immich-status.ts";
import { OneAlbum } from "./one-album.ts";
import { PhotoAlbums } from "./photo-albums.ts";
import { PhotoBuckets } from "./photo-archive-data.ts";
import { PhotoAssets } from "./photo-assets.ts";
import { ArchiveState } from "./photos-archive.ts";
import { Message } from "./photos-message.ts";

export const albumListShown = (search: {
  readonly album?: string | undefined;
  readonly view?: string | undefined;
}) => search.view === "albums" && !search.album;

export const Selected = Schema.Struct({
  asset: PhotoAsset,
  bucket: Schema.NullOr(Schema.String),
  index: Schema.Finite,
});

const onDenied = (result: AsyncResult.AsyncResult<unknown, PhotosProblem>) =>
  Option.exists(AsyncResult.error(result), ({ state }) => state === "denied")
    ? Message.AccessDenied()
    : undefined;

const ready = (status: AsyncResult.AsyncResult<{ readonly state: string }>) =>
  AsyncResult.isSuccess(status) && status.value.state === "ready";

export const PhotosPage = Html.component({
  message: Message,
  model: Schema.Struct({
    archive: ArchiveState,
    denied: Schema.Boolean,
    failed: Schema.Boolean,
    viewer: Schema.NullOr(Selected),
  }),
  name: "PhotosPage",
  props: Schema.Struct({ route: AppRoute.cases.Photos }),
  queries: {
    album: {
      args: ({ model, props, queries }) =>
        !model.denied && props.route.search.album && ready(queries.status)
          ? { id: props.route.search.album }
          : undefined,
      dropPrevious: true,
      onChange: onDenied,
      query: OneAlbum,
      restore: false,
    },
    albums: {
      args: ({ model, props, queries }) =>
        !model.denied &&
        ready(queries.status) &&
        albumListShown(props.route.search)
          ? {}
          : undefined,
      onChange: onDenied,
      query: PhotoAlbums,
      restore: false,
    },
    assets: {
      args: ({ model, props, queries }) => {
        const { album, favorite, q } = props.route.search;
        return model.denied ||
          !ready(queries.status) ||
          albumListShown(props.route.search) ||
          !q?.trim()
          ? undefined
          : {
              album: album ?? "",
              favorite: favorite === "true",
              q: q?.trim() ?? "",
            };
      },
      debounce: "250 millis",
      dropPrevious: true,
      onChange: (result) =>
        AsyncResult.isSuccess(result) &&
        result.value.more._tag === "Failed" &&
        result.value.more.error.state === "denied"
          ? Message.AccessDenied()
          : onDenied(result),
      query: PhotoAssets,
      restore: false,
    },
    buckets: {
      args: ({ model, props, queries }) => {
        const { album, favorite, q } = props.route.search;
        return model.denied ||
          !ready(queries.status) ||
          albumListShown(props.route.search) ||
          q?.trim()
          ? undefined
          : { album: album ?? "", favorite: favorite === "true" };
      },
      dropPrevious: true,
      onChange: onDenied,
      query: PhotoBuckets,
      restore: false,
    },
    detail: {
      args: ({ model }) =>
        !model.denied && model.viewer?.bucket
          ? { id: model.viewer.asset.id }
          : undefined,
      dropPrevious: true,
      onChange: onDenied,
      query: ArchivePhoto,
      restore: false,
    },
    status: {
      args: ({ model }) => (model.denied ? undefined : {}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.state === "denied"
          ? Message.AccessDenied()
          : undefined,
      query: ImmichStatus,
      restore: false,
    },
  },
  restore: false,
});
