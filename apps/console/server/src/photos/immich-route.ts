// Owner-only proxy between the Console's photo page and Immich. Every route
// checks the Photos owner before touching Immich, and nothing is cacheable.
import { FavoriteRequest, photosApi } from "@homelab/api/photos";
import { ByteSize, Config, Effect, Layer, Schema } from "effect";
import {
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, isPhotosOwner } from "../auth/caller.ts";
import { photosCapacityRoute, photosTailnet } from "../photos-capacity.ts";
import {
  Album,
  photoAlbum,
  photoAsset,
  SearchResponse,
} from "./immich-decode.ts";
import { ImmichFailure } from "./immich-failure.ts";
import { media, privateHeaders } from "./immich-media.ts";
import { timeBucket, timeBuckets } from "./immich-timeline.ts";
import { ImmichUpstream, me, readJson, send } from "./immich-upstream.ts";
import type { ImmichConnection, ImmichLive } from "./immich-upstream.ts";

const pageSize = 100;

const Uuid = Schema.String.check(Schema.isUUID());
const IdParams = Schema.Struct({ id: Uuid });
const AssetQuery = Schema.Struct({
  album: Schema.optional(Uuid),
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  favorite: Schema.optional(Schema.Literal("true")),
  q: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});

const reply = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { headers: privateHeaders, status });

const statusOf = {
  "not-found": 404,
  rejected: 502,
  unconfigured: 503,
  unreachable: 502,
} as const;

const problem = (state: keyof typeof statusOf) =>
  reply({ state }, statusOf[state]);

const albums = (immich: ImmichConnection) =>
  readJson(immich, HttpClientRequest.get("/albums"), Schema.Array(Album));

// The structured search shape: Immich pages only this one by cursor, rejects
// it when mixed with the older flat fields, and includes trash unless told not.
// Immich matches names with ILIKE, where these would otherwise be wildcards.
const literal = (text: string) => text.replaceAll(/[\\%_]/gu, "\\$&");

const searchFilter = (query: typeof AssetQuery.Type) => ({
  trashedAt: { eq: null },
  ...(query.q ? { originalFileName: { like: literal(query.q) } } : {}),
  ...(query.favorite ? { isFavorite: { eq: true } } : {}),
  // An album shows all of its members; elsewhere archived and hidden
  // items stay out, as they do in Immich's own timeline.
  ...(query.album
    ? { albumIds: { any: [query.album] } }
    : { visibility: { eq: "timeline" } }),
});

const search = (immich: ImmichConnection, query: typeof AssetQuery.Type) =>
  readJson(
    immich,
    HttpClientRequest.post("/search/metadata").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        filter: searchFilter(query),
        // The order the grid groups days in, so the viewer steps through it.
        orderBy: { direction: "desc", field: "localDateTime" },
        size: pageSize,
        withExif: true,
        ...(query.cursor ? { cursor: query.cursor } : {}),
      })
    ),
    SearchResponse
  );

const assets = (immich: ImmichConnection, query: typeof AssetQuery.Type) =>
  Effect.all([search(immich, query), me(immich)], { concurrency: 2 }).pipe(
    Effect.map(([{ assets: page }, user]) =>
      reply({
        items: page.items.map((asset) => photoAsset(asset, user)),
        nextCursor: page.nextCursor,
        state: "ready",
      })
    )
  );

const immichRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const immich = yield* ImmichUpstream;
    const owner = yield* Config.String("CONSOLE_PHOTOS_OWNER").pipe(
      Config.withDefault("")
    );
    const linkEnabled = yield* Config.String("CONSOLE_PHOTOS_LINK").pipe(
      Config.withDefault("false")
    );
    const tailnetName = yield* Config.String("CONSOLE_TAILNET_NAME").pipe(
      Config.withDefault("")
    );

    const owned = <E, R>(
      handle: (
        connection: ImmichConnection,
        request: HttpServerRequest.HttpServerRequest
      ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>
    ) =>
      Effect.fnUntraced(function* (
        request: HttpServerRequest.HttpServerRequest
      ) {
        if (!(yield* isPhotosOwner(auth, request.headers, owner))) {
          return HttpServerResponse.empty({
            headers: privateHeaders,
            status: 403,
          });
        }
        if (immich === null) {
          return problem("unconfigured");
        }
        return yield* handle(immich, request);
      });

    // Anything that is not an Immich failure is a request we cannot read.
    const guarded = <E, R>(
      effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
      mediaRequest = false
    ) =>
      effect.pipe(
        Effect.catchIf(
          (error) => error instanceof ImmichFailure,
          (failure) =>
            Effect.succeed(
              mediaRequest && failure.state === "rejected"
                ? reply({ state: "rejected" }, 403)
                : problem(failure.state)
            )
        ),
        Effect.orElseSucceed(() => reply({ state: "not-found" }, 400))
      );

    const assetId = Effect.map(
      HttpRouter.schemaPathParams(IdParams),
      (params) => params.id
    );

    return HttpRouter.use(
      Effect.fnUntraced(function* (router) {
        yield* router.add("GET", `${photosApi}/status`, (request) =>
          Effect.gen(function* () {
            if (!(yield* isPhotosOwner(auth, request.headers, owner))) {
              return HttpServerResponse.empty({
                headers: privateHeaders,
                status: 403,
              });
            }
            const state =
              immich === null
                ? "unconfigured"
                : yield* albums(immich).pipe(
                    Effect.match({
                      onFailure: (error) =>
                        error.state === "rejected"
                          ? ("rejected" as const)
                          : ("unreachable" as const),
                      onSuccess: () => "ready" as const,
                    })
                  );
            return reply({
              state,
              tailnet: photosTailnet(
                linkEnabled === "true",
                request.headers.host,
                tailnetName
              ),
            });
          })
        );
        yield* router.add(
          "GET",
          `${photosApi}/assets`,
          owned((connection) =>
            guarded(
              HttpServerRequest.schemaSearchParams(AssetQuery).pipe(
                Effect.flatMap((query) => assets(connection, query))
              )
            )
          )
        );
        yield* router.add(
          "GET",
          `${photosApi}/buckets`,
          owned((connection) =>
            guarded(
              Effect.map(timeBuckets(connection), (result) => reply(result))
            )
          )
        );
        yield* router.add(
          "GET",
          `${photosApi}/bucket`,
          owned((connection) =>
            guarded(
              Effect.map(timeBucket(connection), (result) => reply(result))
            )
          )
        );
        yield* router.add(
          "GET",
          `${photosApi}/albums`,
          owned((connection) =>
            guarded(
              Effect.map(albums(connection), (list) =>
                reply({ albums: list.map(photoAlbum), state: "ready" })
              )
            )
          )
        );
        yield* router.add(
          "GET",
          `${photosApi}/albums/:id`,
          owned((connection) =>
            guarded(
              Effect.gen(function* () {
                const id = yield* assetId;
                const album = yield* readJson(
                  connection,
                  HttpClientRequest.get(`/albums/${id}`),
                  Album
                );
                return reply({ album: photoAlbum(album), state: "ready" });
              })
            )
          )
        );
        for (const rendition of [
          "original",
          "preview",
          "thumbnail",
          "video",
        ] as const) {
          yield* router.add(
            "GET",
            `${photosApi}/assets/:id/${rendition}`,
            owned((connection, request) =>
              guarded(
                Effect.flatMap(assetId, (id) =>
                  media(
                    connection,
                    id,
                    rendition,
                    request.headers.range,
                    rendition === "original" &&
                      new URL(request.url, "http://localhost").searchParams.get(
                        "preview"
                      ) === "true"
                  )
                ),
                true
              )
            )
          );
        }
        // The one write. It is logged because it changes the owner's library.
        yield* router.add(
          "PUT",
          `${photosApi}/assets/:id/favorite`,
          owned((connection, request) =>
            guarded(
              Effect.gen(function* () {
                const id = yield* assetId;
                const { favorite } = yield* request.json.pipe(
                  Effect.provideService(
                    HttpServerRequest.MaxBodySize,
                    ByteSize.kibibytes(1)
                  ),
                  Effect.flatMap(Schema.decodeUnknownEffect(FavoriteRequest))
                );
                yield* send(
                  connection,
                  HttpClientRequest.patch(`/assets/${id}`).pipe(
                    HttpClientRequest.bodyJsonUnsafe({ isFavorite: favorite })
                  )
                );
                yield* Effect.logInfo("photos favorite changed").pipe(
                  Effect.annotateLogs({ assetId: id, caller: owner, favorite })
                );
                return reply({ favorite, state: "ready" });
              })
            )
          )
        );
      })
    );
  })
);

export const photosRoutes = (immich: typeof ImmichLive) =>
  Layer.mergeAll(photosCapacityRoute, immichRoutes.pipe(Layer.provide(immich)));
