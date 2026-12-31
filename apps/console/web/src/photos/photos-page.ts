import type { PhotosProblem, TimeBucketsResponse } from "@homelab/api/photos";
import { PageLayout } from "@homelab/design/PageLayout";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

import { immichHref } from "../overview/photos-service.ts";
import { AppRoute } from "../registry/routes.ts";
import { archiveScope } from "./photo-archive-data.ts";
import { LoadPhotoMonth } from "./photo-month-request.ts";
import {
  adjacentPhotos,
  beginArchiveMonth,
  fromBucket,
  loadedAssets,
  neighbors,
  receiveArchiveMonth,
  stepArchive,
  withFavorite,
} from "./photos-archive-viewer.ts";
import {
  initialArchive,
  moveViewport,
  reposition,
  updateMonth,
} from "./photos-archive.ts";
import { Body } from "./photos-body.ts";
import { PhotosPage } from "./photos-component.ts";
import { PhotosServices } from "./photos-data.ts";
import { defaultZoom } from "./photos-layout.ts";
import { Message } from "./photos-message.ts";
import { Viewer, ViewerMonthRequest } from "./photos-viewer.ts";
import { SetFavorite } from "./set-favorite.ts";

import "./photos.css";

const indexOf = (
  query: AsyncResult.AsyncResult<typeof TimeBucketsResponse.Type, PhotosProblem>
) => Option.getOrUndefined(AsyncResult.value(query))?.buckets ?? [];

const topFocus = { id: null, y: 0 };

export const PhotosPageLive = PhotosPage.make({
  init: ({ props }) => ({
    archive: initialArchive(archiveScope(props.route.search), defaultZoom),
    denied: false,
    failed: false,
    viewer: null,
  }),
  onPropsChange: (props, previous) => {
    const scope = archiveScope(props.route.search);
    return scope !== archiveScope(previous.route.search) ||
      props.route.search.view !== previous.route.search.view
      ? Message.ArchiveChanged({ scope })
      : undefined;
  },
  subscriptions: ({ model }) =>
    model.viewer === null
      ? []
      : [
          // The viewer is modal, where page shortcuts are off by default.
          HtmlSubscription.shortcuts([
            {
              key: "ArrowLeft",
              message: Message.Stepped({ delta: -1 }),
              whileModal: true,
            },
            {
              key: "ArrowRight",
              message: Message.Stepped({ delta: 1 }),
              whileModal: true,
            },
          ]),
        ],
  update: {
    AccessDenied: ($) =>
      $.run(Command.interrupt(LoadPhotoMonth)).evolve({
        archive: initialArchive("", defaultZoom),
        denied: true,
        failed: false,
        viewer: null,
      }),
    ArchiveChanged: ($, { scope }) =>
      $.run(Command.interrupt(LoadPhotoMonth)).evolve({
        archive: initialArchive(scope, $.model.archive.zoom),
        failed: false,
        viewer: null,
      }),
    ArchiveMoved: ($, { viewport }) => {
      const { archive } = $.model;
      const last = archive.viewport;
      if (
        last.width === viewport.width &&
        last.height === viewport.height &&
        last.top === viewport.top
      ) {
        return $.model;
      }
      const buckets = indexOf($.queries.buckets);
      const next = moveViewport(archive, viewport, buckets);
      return $.evolve({
        archive:
          last.width !== viewport.width && viewport.top > 0
            ? reposition(buckets, archive, next, topFocus, null)
            : next,
      });
    },
    ClearedFocalShift: ($) => {
      const { archive } = $.model;
      return archive.focalShift === null
        ? $.model
        : $.evolve({ archive: { ...archive, focalShift: null } });
    },
    ClosedViewer: ($) =>
      $.evolve({
        archive: { ...$.model.archive, viewerStep: null },
        failed: false,
        viewer: null,
      }),
    FailedFavorite: ($) => $.evolve({ failed: true }),
    LoadedMore: ($) => $.loadMore("assets"),
    MonthLoaded: ($, args) =>
      $.evolve(
        receiveArchiveMonth(
          $.model.archive,
          indexOf($.queries.buckets),
          $.model.viewer,
          args
        )
      ),
    MonthRequested: ($, args) => {
      const archive = beginArchiveMonth($.model.archive, args);
      return archive
        ? $.evolve({ archive }).run(LoadPhotoMonth.make(args))
        : $.model;
    },
    MonthRetried: ($, { timeBucket }) => {
      const { archive } = $.model;
      const retry = (archive.entries[timeBucket]?.retry ?? 0) + 1;
      return $.evolve({
        archive: {
          ...archive,
          entries: updateMonth(archive.entries, timeBucket, {
            items: null,
            retry,
            unavailable: false,
          }),
        },
      });
    },
    OpenedBucketPhoto: ($, { asset, index, timeBucket }) =>
      $.evolve({ failed: false, viewer: fromBucket(asset, index, timeBucket) }),
    OpenedPhoto: ($, { asset, index }) =>
      $.evolve({ failed: false, viewer: { asset, bucket: null, index } }),
    SavedFavorite: ($, { favorite, id }) => {
      const { archive, viewer } = $.model;
      const updated = withFavorite(
        archive,
        $.props.route.search.favorite === "true",
        { favorite, id }
      );
      return $.evolve({
        archive: reposition(
          indexOf($.queries.buckets),
          archive,
          updated,
          topFocus,
          null
        ),
        viewer:
          viewer?.asset.id === id
            ? { ...viewer, asset: { ...viewer.asset, favorite } }
            : viewer,
      });
    },
    Stepped: ($, { delta }) => {
      const { archive, viewer } = $.model;
      if (viewer === null) {
        return $.model;
      }
      if (viewer.bucket !== null) {
        const buckets = indexOf($.queries.buckets);
        return $.evolve({
          ...stepArchive(archive, buckets, viewer, delta),
          failed: false,
        });
      }
      const items = loadedAssets($.queries.assets);
      const { next, previous } = neighbors(items, viewer);
      const index = delta === 1 ? next : previous;
      const asset = items[index];
      if (asset !== undefined) {
        return $.evolve({
          failed: false,
          viewer: { asset, bucket: null, index },
        });
      }
      return delta === 1 ? $.loadMore("assets") : $.model;
    },
    ToggledFavorite: ($) => {
      const asset = $.model.viewer?.asset;
      return asset === undefined
        ? $.model
        : $.evolve({ failed: false }).run(
            SetFavorite.make({ favorite: !asset.favorite, id: asset.id }).pipe(
              Command.match({
                onFailure: (denied) =>
                  denied ? Message.AccessDenied() : Message.FailedFavorite(),
                onSuccess: (message) => message,
              })
            )
          );
    },
    ToggledFavorites: ($) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          favorite: $.props.route.search.favorite ? undefined : "true",
        }).pipe(Command.asNoop)
      ),
    UpdatedSearch: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          q: value || undefined,
        }).pipe(Command.asNoop)
      ),
    Zoomed: ($, { end, focus, jump, zoom }) => {
      const { archive, viewer } = $.model;
      if (viewer !== null || (jump === null && archive.zoom === zoom)) {
        return $.model;
      }
      return $.evolve({
        archive: reposition(
          indexOf($.queries.buckets),
          archive,
          { ...archive, atEnd: end ?? false, zoom },
          focus,
          jump
        ),
      });
    },
  },
  view: (h, { archive, denied, failed, viewer }) => {
    const items = loadedAssets(h.queries.assets);
    const around = viewer === null ? null : neighbors(items, viewer);
    const adjacent = viewer?.bucket
      ? adjacentPhotos(archive.entries, indexOf(h.queries.buckets), viewer)
      : null;
    const detail = Option.getOrUndefined(AsyncResult.value(h.queries.detail));
    const asset =
      viewer && detail?.id === viewer.asset.id
        ? { ...detail, favorite: viewer.asset.favorite }
        : (viewer?.asset ?? null);
    const status = AsyncResult.value(h.queries.status);
    const link = denied
      ? null
      : immichHref(
          Option.getOrUndefined(Option.map(status, ({ tailnet }) => tailnet))
        );
    const album =
      !denied && h.props.route.search.album
        ? AsyncResult.value(h.queries.album)
        : Option.none();
    return PageLayout(h, {
      actions: link
        ? h.a
            .class("button", "button-secondary", "button-sm")
            .attrs({ href: link, rel: "noreferrer", target: "_blank" })
            .children("Open Immich")
        : undefined,
      body: h.div.class("photos").children(
        Body(h, denied, archive, viewer !== null),
        ViewerMonthRequest(h, archive),
        Viewer(h, {
          archive,
          asset: denied ? null : asset,
          failed,
          hasNext: adjacent
            ? adjacent.next !== null
            : around !== null && items[around.next] !== undefined,
          hasPrevious: adjacent
            ? adjacent.previous !== null
            : around !== null && items[around.previous] !== undefined,
          saving: h.isRunning(SetFavorite),
        })
      ),
      layout: "dashboard",
      title: Option.match(album, {
        onNone: () => "Photos",
        onSome: ({ album: selected }) => selected.name,
      }),
    });
  },
}).pipe(Component.provide(PhotosServices));
