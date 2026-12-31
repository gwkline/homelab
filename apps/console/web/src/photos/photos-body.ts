// What the page shows under its header, including every state where there
// are no photos to show.
import type { PhotosProblem } from "@homelab/api/photos";
import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { SkeletonRows } from "@homelab/design/Skeleton";
import { SearchField } from "@homelab/design/TextField";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount } from "effect/ui";
import { HtmlMount } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { PanelLinks } from "../shell/panel-links.ts";
import { albumListShown, PhotosPage } from "./photos-component.ts";
import { problemReasons } from "./photos-format.ts";
import { Message } from "./photos-message.ts";
import { ArchiveTimeline } from "./photos-timeline.ts";
import { Albums, Timeline } from "./photos-views.ts";

const Failure = PhotosPage.fragment((h, state: PhotosProblem["state"]) =>
  EmptyState(h, {
    icon: "layoutDashboard",
    reason: problemReasons[state],
  })
);

const Assets = PhotosPage.fragment((h) =>
  AsyncResult.match(h.queries.assets, {
    onFailure: () =>
      Failure(
        h,
        Option.match(AsyncResult.error(h.queries.assets), {
          onNone: () => "unreachable" as const,
          onSome: (error) => error.state,
        })
      ),
    onInitial: () => SkeletonRows(h, { label: "Loading photos", rows: 3 }),
    onSuccess: ({ value }) => {
      const { album, favorite, q } = h.props.route.search;
      if (value.items.length === 0) {
        let reason = "No photos yet.";
        if (q || favorite) {
          reason = q ? "No matching photos." : "No favorites yet.";
        } else if (album) {
          reason = "This album is empty.";
        }
        return EmptyState(h, { icon: "search", reason });
      }
      return h.div.class("photos-results").children(
        Timeline(h, value.items, (asset, index) =>
          Message.OpenedPhoto({ asset, index })
        ),
        value.more._tag === "Failed"
          ? InlineAlert(h, {
              kind: "warn",
              reason: "More photos could not be loaded.",
            })
          : null,
        value.more._tag === "Available"
          ? h.div
              .attrs({ "aria-hidden": "true" })
              .onMount(
                HtmlMount.OnScreen({ rootMargin: `${800}px` }).pipe(
                  Mount.map((visible) =>
                    visible ? Message.LoadedMore() : Component.noop
                  )
                )
              )
          : null,
        value.more._tag === "Loading"
          ? h.p.attrs({ role: "status" }).children("Loading more photos…")
          : null,
        value.more._tag === "Failed"
          ? Button(h, {
              label: "Retry",
              onClick: Message.LoadedMore(),
              variant: "secondary",
            })
          : null
      );
    },
  })
);

const emptyArchive = ({
  album,
  favorite,
}: {
  readonly album?: string | undefined;
  readonly favorite?: string | undefined;
}) => {
  if (favorite) {
    return "No favorites yet.";
  }
  return album ? "This album is empty." : "No photos yet.";
};

const Archive = PhotosPage.fragment(
  (h, archive: Parameters<typeof ArchiveTimeline>[2], viewer: boolean) =>
    AsyncResult.match(h.queries.buckets, {
      onFailure: () =>
        Failure(
          h,
          Option.match(AsyncResult.error(h.queries.buckets), {
            onNone: () => "unreachable" as const,
            onSome: (error) => error.state,
          })
        ),
      onInitial: () =>
        SkeletonRows(h, { label: "Loading photo archive", rows: 3 }),
      onSuccess: ({ value }) =>
        value.buckets.length > 0
          ? ArchiveTimeline(h, value.buckets, archive, viewer)
          : EmptyState(h, {
              icon: "search",
              reason: emptyArchive(h.props.route.search),
            }),
    })
);

export const Body = PhotosPage.fragment(
  (
    h,
    denied: boolean,
    archive: Parameters<typeof ArchiveTimeline>[2],
    viewer: boolean
  ) => {
    if (denied) {
      return Failure(h, "denied");
    }
    const status = AsyncResult.value(h.queries.status);
    if (Option.isNone(status)) {
      return SkeletonRows(h, { label: "Checking Immich", rows: 3 });
    }
    if (status.value.state !== "ready") {
      return Failure(h, status.value.state);
    }
    const { album, favorite, q, view } = h.props.route.search;
    const albumsView = view === "albums" || album !== undefined;
    return h.div.class("photos-content").children(
      PanelLinks(h, "Photo views", [
        {
          href: AppRoute.Photos.href(),
          label: "Timeline",
          selected: !albumsView,
        },
        {
          href: AppRoute.Photos.href({ search: { view: "albums" } }),
          label: "Albums",
          selected: albumsView,
        },
      ]),
      albumListShown(h.props.route.search)
        ? AsyncResult.match(h.queries.albums, {
            onFailure: () => Failure(h, "unreachable"),
            onInitial: () =>
              SkeletonRows(h, { label: "Loading albums", rows: 3 }),
            onSuccess: ({ value }) => Albums(h, value.albums),
          })
        : h.div.class("photos-content").children(
            h.div.class("photos-filters").children(
              SearchField(h, {
                hideLabel: true,
                id: "photos-search",
                label: "Search by file name",
                onClear: () => Message.UpdatedSearch({ value: "" }),
                onUpdate: (value) => Message.UpdatedSearch({ value }),
                placeholder: "Search by file name",
                value: q ?? "",
              }),
              // ui-button: a pressed state Button does not offer
              h.button
                .class("button", "button-secondary", "button-md")
                .attrs({
                  "aria-pressed": favorite ? "true" : "false",
                  type: "button",
                })
                .on("click", Message.ToggledFavorites())
                .children("Favorites only")
            ),
            q?.trim() ? Assets(h) : Archive(h, archive, viewer)
          )
    );
  }
);
