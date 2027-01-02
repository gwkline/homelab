// The grids: photos grouped by day, and albums as covers.
import type { PhotoAlbum, PhotoAsset } from "@homelab/api/photos";
import { EmptyState } from "@homelab/design/EmptyState";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { byDay, dayLabel, takenLabel } from "./photos-format.ts";
import { PhotoMedia } from "./photos-media.ts";

const Tile = <M>(h: Html.H<M>, asset: PhotoAsset, onOpen: M) =>
  h.div
    .key(asset.id)
    .class("photos-grid-item")
    .children(
      // ui-button: the whole photograph is the control that opens it
      h.button
        .key(asset.id)
        .attrs({
          "aria-label": `${asset.name}, ${takenLabel(asset.takenAt)}${asset.favorite ? ", favorite" : ""}`,
          type: "button",
        })
        .class("button", "button-ghost", "button-md", "photos-tile")
        .on("click", onOpen)
        .children(
          asset.type === "video"
            ? h.span.class("photos-flag").children("Video")
            : null,
          asset.favorite
            ? h.span
                .class("photos-flag", "photos-flag-favorite")
                .attrs({ "aria-hidden": "true" })
                .children("★")
            : null
        ),
      PhotoMedia(
        h,
        asset.id,
        true,
        h.img.class("photos-image").attrs({
          alt: "",
          decoding: "async",
        })
      )
    );

export const Timeline = <M>(
  h: Html.H<M>,
  assets: readonly PhotoAsset[],
  onOpen: (asset: PhotoAsset, index: number) => M
) =>
  h.div.class("photos-days").children(
    byDay(assets).map(([day, members]) =>
      h.section
        .key(day)
        .attrs({ "aria-labelledby": `photos-day-${day}` })
        .children(
          // ui-heading: each day heads its own group inside the page
          h.h2
            .class("photos-day")
            .attrs({ id: `photos-day-${day}` })
            .children(dayLabel(day)),
          h.div
            .class("photos-grid")
            .children(
              members.map(({ asset, index }) =>
                Tile(h, asset, onOpen(asset, index))
              )
            )
        )
    )
  );

export const Albums = <M>(h: Html.H<M>, albums: readonly PhotoAlbum[]) =>
  albums.length === 0
    ? EmptyState(h, { icon: "layoutDashboard", reason: "No albums yet." })
    : h.ul.class("photos-albums").children(
        albums.map((album) =>
          h.li
            .key(album.id)
            .class("photos-album-item")
            .children(
              h.a
                .class("photos-album")
                .attrs({
                  href: AppRoute.Photos.href({ search: { album: album.id } }),
                })
                .children(
                  album.coverId === null
                    ? h.span
                        .class("photos-album-placeholder")
                        .attrs({ "aria-hidden": "true" })
                    : null,
                  h.strong.children(album.name),
                  h.span.children(
                    `${album.count} ${album.count === 1 ? "item" : "items"}`
                  )
                ),
              album.coverId === null
                ? null
                : PhotoMedia(
                    h,
                    album.coverId,
                    true,
                    h.img.class("photos-image").attrs({ alt: "" })
                  )
            )
        )
      );
