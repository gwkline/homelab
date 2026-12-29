import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { formatBytes } from "../storage/storage-number-format.ts";
import { Recovery } from "./photos-recovery.ts";
import { immichHref } from "./photos-service.ts";
import type { photosService } from "./photos-service.ts";

const extras = {
  recovery: Schema.optionalKey(Recovery),
  tailnet: Schema.optionalKey(Schema.NullOr(Schema.String)),
};
const Reading = Schema.Union([
  Schema.Struct({ ...extras, state: Schema.Literal("unknown") }),
  Schema.Struct({
    observedAt: Schema.Int,
    ...extras,
    state: Schema.Literal("stale"),
  }),
  Schema.Struct({
    availableBytes: Schema.Int,
    capacityBytes: Schema.Int,
    observedAt: Schema.Int,
    ...extras,
    state: Schema.Literals(["available", "pressure"]),
  }),
]);

const Result = Schema.Union([
  Reading,
  Schema.Struct({ state: Schema.Literal("denied") }),
  Schema.Struct({ state: Schema.Literal("unavailable") }),
]);

export type PhotosReading = typeof Result.Type | null;

export class PhotosCapacity extends Query.Service<PhotosCapacity>()(
  "overview/PhotosCapacity",
  {
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "1 minute",
    staleTime: "0 seconds",
    success: Result,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        client.get("/api/photos/capacity").pipe(
          Effect.flatMap((response) =>
            response.status === 403
              ? Effect.succeed<typeof Result.Type>({ state: "denied" })
              : HttpClientResponse.filterStatusOk(response).pipe(
                  Effect.flatMap(HttpClientResponse.schemaBodyJson(Reading))
                )
          ),
          Effect.timeout("5 seconds"),
          Effect.orElseSucceed(() => ({ state: "unavailable" as const }))
        )
    )
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

const checked = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export const photosPanel = <M>(
  h: Html.H<M>,
  reading: PhotosReading,
  service: ReturnType<typeof photosService>
) => {
  if (
    !reading ||
    reading.state === "denied" ||
    reading.state === "unavailable"
  ) {
    return null;
  }
  const href = immichHref(reading.tailnet);
  const title = h.div
    .class("overview-panel-heading")
    .children(
      h.h2.attr("id", "photos-heading").children("Photos"),
      href
        ? h.a.attrs({ href, rel: "noreferrer" }).children("Open Immich")
        : null
    );
  const status = service.app
    ? h.p.class("photos-outage").children(
        h.strong.children(service.label),
        h.a
          .attr(
            "href",
            AppRoute.Workloads.href({
              params: { "*": `photos/Deployment/${service.app}` },
            })
          )
          .children("View app")
      )
    : h.p.children(service.label);
  const panel = h.section.class("overview-panel", "photos-storage").attrs({
    "aria-labelledby": "photos-heading",
    "data-state": reading.state,
  });
  if (reading.state === "unknown" || reading.state === "stale") {
    return panel.children(
      title,
      status,
      h.p.children(
        reading.state === "unknown"
          ? "Free space is unknown. Check the media disk and its monitor."
          : `Last checked ${checked(reading.observedAt)}. Check the disk monitor before importing photos.`
      )
    );
  }
  const used = 100 * (1 - reading.availableBytes / reading.capacityBytes);
  return panel.children(
    title,
    h.div
      .class("overview-panel-heading")
      .children(
        status,
        h.strong.children(
          `${formatBytes(reading.availableBytes)} free of ${formatBytes(reading.capacityBytes)}`
        )
      ),
    h.div
      .class("capacity-track")
      .attrs({ "aria-hidden": "true" })
      .children(
        h.span.class("capacity-fill").attrs({ style: `width: ${used}%` })
      ),
    reading.state === "pressure"
      ? h.strong.children(
          "Pause imports. Less than 25% of the media disk is free."
        )
      : null,
    h.p
      .class("photos-caption")
      .children(h.span.children(`Checked ${checked(reading.observedAt)}`))
  );
};
