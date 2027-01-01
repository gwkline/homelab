import type { PhotoAsset, PhotosProblem } from "@homelab/api/photos";
import { PageLayout } from "@homelab/design/PageLayout";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

import { immichHref } from "../overview/photos-service.ts";
import { AppRoute } from "../registry/routes.ts";
import { Body } from "./photos-body.ts";
import { PhotosPage } from "./photos-component.ts";
import type { Selected } from "./photos-component.ts";
import { PhotosServices } from "./photos-data.ts";
import { Message } from "./photos-message.ts";
import { OperationsPanel } from "./photos-operations.ts";
import { Viewer } from "./photos-viewer.ts";
import { SetFavorite } from "./set-favorite.ts";

import "./photos.css";

const loadedAssets = (
  result: AsyncResult.AsyncResult<
    { readonly items: readonly PhotoAsset[] },
    PhotosProblem
  >
) =>
  Option.match(AsyncResult.value(result), {
    onNone: () => [],
    onSome: ({ items }) => items,
  });

// A favorite filter can drop the open photo from the list; its old position
// then holds the photo that followed it.
const neighbors = (
  items: readonly PhotoAsset[],
  viewer: typeof Selected.Type
) => {
  const found = items.findIndex((item) => item.id === viewer.asset.id);
  const at = found === -1 ? viewer.index : found;
  return {
    next: found === -1 ? at : at + 1,
    previous: at - 1,
  };
};

export const PhotosPageLive = PhotosPage.make({
  init: () => ({ denied: false, failed: false, viewer: null }),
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
      $.evolve({ denied: true, failed: false, viewer: null }),
    ClosedViewer: ($) => $.evolve({ failed: false, viewer: null }),
    FailedFavorite: ($) => $.evolve({ failed: true }),
    LoadedMore: ($) => $.loadMore("assets"),
    OpenedPhoto: ($, { asset, index }) =>
      $.evolve({ failed: false, viewer: { asset, index } }),
    SavedFavorite: ($, { favorite, id }) =>
      $.model.viewer?.asset.id === id
        ? $.evolve({
            viewer: {
              ...$.model.viewer,
              asset: { ...$.model.viewer.asset, favorite },
            },
          })
        : $.model,
    Stepped: ($, { delta }) => {
      const { viewer } = $.model;
      if (viewer === null) {
        return $.model;
      }
      const items = loadedAssets($.queries.assets);
      const { next, previous } = neighbors(items, viewer);
      const index = delta === 1 ? next : previous;
      const asset = items[index];
      if (asset !== undefined) {
        return $.evolve({ failed: false, viewer: { asset, index } });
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
  },
  view: (h, { denied, failed, viewer }) => {
    const items = loadedAssets(h.queries.assets);
    const around = viewer === null ? null : neighbors(items, viewer);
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
        denied ? null : OperationsPanel(h),
        Body(h, denied),
        Viewer(h, {
          asset: denied ? null : (viewer?.asset ?? null),
          failed,
          hasNext: around !== null && items[around.next] !== undefined,
          hasPrevious: around !== null && items[around.previous] !== undefined,
          saving: h.isRunning(SetFavorite),
        })
      ),
      layout: "dashboard",
      title: Option.match(album, {
        onNone: () => "Photos",
        onSome: (detail) => detail.album.name,
      }),
    });
  },
}).pipe(Component.provide(PhotosServices));
