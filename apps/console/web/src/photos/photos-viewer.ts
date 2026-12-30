// One photo at full size with what Immich knows about it. The dialog owns
// focus and Escape; arrow keys are bound by the page while it is open.
import { mediaPath } from "@homelab/api/photos";
import type { PhotoAsset } from "@homelab/api/photos";
import { Button } from "@homelab/design/Button";
import { Dialog } from "@homelab/design/Dialog";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import type { Html } from "effect/ui/html";

import { factsOf } from "./photos-format.ts";
import { PhotoMedia } from "./photos-media.ts";
import { Message } from "./photos-message.ts";

export interface ViewerState {
  readonly asset: PhotoAsset | null;
  readonly failed: boolean;
  readonly hasNext: boolean;
  readonly hasPrevious: boolean;
  readonly saving: boolean;
}

const Media = <M>(h: Html.H<M>, asset: PhotoAsset) =>
  PhotoMedia(
    h,
    asset.id,
    false,
    asset.type === "video"
      ? h.video
          .key(asset.id)
          .class("photos-media")
          .attrs({
            "aria-label": asset.name,
            controls: "",
            preload: "metadata",
            src: mediaPath(asset.id, "video"),
          })
      : h.img
          .key(asset.id)
          .class("photos-media")
          .attrs({
            alt: asset.description ?? asset.name,
          }),
    asset.canPreviewOriginal === true && asset.isEdited === false
  );

const Body = (h: Html.H<typeof Message.Type>, state: ViewerState) => {
  const { asset } = state;
  if (asset === null) {
    return null;
  }
  return h.div.class("photos-viewer").children(
    Media(h, asset),
    h.div.class("photos-steps").children(
      Button(h, {
        disabled: !state.hasPrevious,
        label: "Previous",
        onClick: Message.Stepped({ delta: -1 }),
        variant: "secondary",
      }),
      asset.isEdited === false
        ? h.a
            .class("button", "button-ghost", "button-md")
            .attrs({
              download: asset.name,
              href: mediaPath(asset.id, "original"),
            })
            .children("Download original")
        : null,
      Button(h, {
        disabled: !state.hasNext,
        label: "Next",
        onClick: Message.Stepped({ delta: 1 }),
        variant: "secondary",
      })
    ),
    state.failed
      ? InlineAlert(h, {
          kind: "warn",
          reason: "The favorite was not saved. Try again.",
          role: "alert",
        })
      : null,
    asset.owned
      ? null
      : h.p.children("Only the person who added this can favorite it."),
    asset.description === null ? null : h.p.children(asset.description),
    KeyValueGrid(h, { facts: factsOf(asset), label: "Photo details" })
  );
};

export const Viewer = (h: Html.H<typeof Message.Type>, state: ViewerState) =>
  // Always mounted, so closing returns focus to the photo that opened it.
  Dialog(h, {
    action: state.asset?.owned
      ? {
          disabled: state.saving,
          label: state.asset.favorite
            ? "Remove from favorites"
            : "Add to favorites",
          onClick: Message.ToggledFavorite(),
        }
      : undefined,
    cancelLabel: "Close",
    children: Body(h, state),
    onClose: () => Message.ClosedViewer(),
    open: state.asset !== null,
    title: state.asset?.name ?? "Photo",
  });
