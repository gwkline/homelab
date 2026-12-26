import { PhotoAsset } from "@homelab/api/photos";
import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { ImmichStatus } from "./immich-status.ts";
import { OneAlbum } from "./one-album.ts";
import { PhotoAlbums } from "./photo-albums.ts";
import { PhotoAssets } from "./photo-assets.ts";
import { Message } from "./photos-message.ts";

export const albumListShown = (search: {
  readonly album?: string | undefined;
  readonly view?: string | undefined;
}) => search.view === "albums" && !search.album;

export const Selected = Schema.Struct({
  asset: PhotoAsset,
  index: Schema.Finite,
});

export const PhotosPage = Html.component({
  message: Message,
  model: Schema.Struct({
    failed: Schema.Boolean,
    viewer: Schema.NullOr(Selected),
  }),
  name: "PhotosPage",
  props: Schema.Struct({ route: AppRoute.cases.Photos }),
  queries: {
    album: {
      args: ({ props }) =>
        props.route.search.album ? { id: props.route.search.album } : undefined,
      dropPrevious: true,
      query: OneAlbum,
    },
    albums: {
      args: ({ props }) =>
        albumListShown(props.route.search) ? {} : undefined,
      query: PhotoAlbums,
    },
    assets: {
      args: ({ props }) => {
        const { album, favorite, q } = props.route.search;
        return albumListShown(props.route.search)
          ? undefined
          : {
              album: album ?? "",
              favorite: favorite === "true",
              q: q?.trim() ?? "",
            };
      },
      debounce: "250 millis",
      dropPrevious: true,
      query: PhotoAssets,
    },
    status: { args: () => ({}), query: ImmichStatus },
  },
});
