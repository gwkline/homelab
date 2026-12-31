// Streams one rendition of an asset from Immich to the owner's browser.
import type { PhotoRendition } from "@homelab/api/photos";
import { Effect } from "effect";
import { HttpClientRequest, HttpServerResponse } from "effect/http";

import {
  browserImage,
  canPreviewOriginal,
  OriginalPreviewAsset,
} from "./immich-decode.ts";
import { readJson, send } from "./immich-upstream.ts";
import type { ImmichConnection } from "./immich-upstream.ts";

export const privateHeaders = { "cache-control": "private, no-store" };

const upstreamMedia = {
  original: (id: string) => `/assets/${id}/original`,
  preview: (id: string) => `/assets/${id}/thumbnail?size=preview`,
  thumbnail: (id: string) => `/assets/${id}/thumbnail?size=thumbnail`,
  video: (id: string) => `/assets/${id}/video/playback`,
} satisfies Record<PhotoRendition, (id: string) => string>;

// Uploaded files are served from the Console's own origin, so a browser must
// never run one as a document.
const mediaType = /^(?:image|video)\/[\w.+-]+$/u;
const mediaHeaders = {
  ...privateHeaders,
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "x-content-type-options": "nosniff",
};

const streamMedia = (
  immich: ImmichConnection,
  id: string,
  rendition: PhotoRendition,
  range: string | undefined,
  previewOriginal = false
) =>
  send(
    immich,
    HttpClientRequest.get(upstreamMedia[rendition](id)).pipe(
      previewOriginal
        ? HttpClientRequest.setUrlParam("edited", "true")
        : (request) => request,
      range ? HttpClientRequest.setHeader("range", range) : (request) => request
    )
  ).pipe(
    Effect.map((response) => {
      const type = response.headers["content-type"] ?? "";
      if (previewOriginal && !browserImage(type)) {
        return HttpServerResponse.empty({ headers: mediaHeaders, status: 415 });
      }
      const length = response.headers["content-length"];
      const forwarded = ["accept-ranges", "content-range"].flatMap((name) => {
        const value = response.headers[name];
        return value === undefined ? [] : [[name, value] as const];
      });
      return HttpServerResponse.stream(response.stream, {
        contentLength: length === undefined ? undefined : Number(length),
        contentType: mediaType.test(type) ? type : "application/octet-stream",
        headers: {
          ...mediaHeaders,
          ...Object.fromEntries(forwarded),
          ...(rendition === "original"
            ? { "content-disposition": "attachment" }
            : {}),
        },
        status: response.status,
      });
    })
  );

export const media = (
  immich: ImmichConnection,
  id: string,
  rendition: PhotoRendition,
  range: string | undefined,
  previewOriginal: boolean
) => {
  if (rendition !== "original") {
    return streamMedia(immich, id, rendition, range);
  }
  return readJson(
    immich,
    HttpClientRequest.get(`/assets/${id}`),
    OriginalPreviewAsset
  ).pipe(
    Effect.flatMap((asset) =>
      asset.isEdited === false &&
      (!previewOriginal || canPreviewOriginal(asset))
        ? streamMedia(
            immich,
            id,
            rendition,
            previewOriginal ? undefined : range,
            previewOriginal
          )
        : Effect.succeed(
            HttpServerResponse.empty({ headers: mediaHeaders, status: 415 })
          )
    )
  );
};
