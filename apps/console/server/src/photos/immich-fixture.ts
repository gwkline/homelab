// A small in-memory Immich for dev and tests. It answers the v4 routes the
// proxy calls, so the real proxy code runs unchanged against it.
import { DateTime, Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";

import { decodeFixtureBody } from "./immich-decode.ts";
import {
  albumBody,
  albumMembers,
  fixtureId,
  fixtureUser,
  makeAsset,
  picture,
} from "./immich-fixture-library.ts";
import type { FixtureAsset } from "./immich-fixture-library.ts";
import { ImmichUpstream } from "./immich-upstream.ts";

export { fixtureId } from "./immich-fixture-library.ts";

export const fixtureApiKey = "fixture-immich-key";

// Enough items for a second page.
const assetCount = 130;

// Immich's ILIKE: % and _ are wildcards unless a backslash precedes them.
const nameMatches = (name: string, like = "") => {
  const pattern = (like.match(/\\.|./gu) ?? []).map((token) => {
    if (token === "%") {
      return ".*";
    }
    return token === "_" ? "." : RegExp.escape(token.slice(-1));
  });
  return new RegExp(pattern.join(""), "iu").test(name);
};

type Body = Effect.Success<ReturnType<typeof decodeFixtureBody>>;

const json = (body: unknown, status = 200) => Response.json(body, { status });

const bucketOf = (asset: FixtureAsset) =>
  `${asset.localDateTime.slice(0, 7)}-01`;

const timelineAssets = (
  assets: readonly FixtureAsset[],
  params: URLSearchParams
) => {
  const album = params.get("albumId");
  const members = album === null ? null : (albumMembers.get(album) ?? []);
  const favorite = params.get("isFavorite");
  return assets.filter(
    (asset) =>
      (members ? members.includes(asset.id) : asset.ownerId === fixtureUser) &&
      (favorite === null || asset.isFavorite === (favorite === "true"))
  );
};

const bucketCounts = (assets: readonly FixtureAsset[]) =>
  [...Map.groupBy(assets, bucketOf)]
    .toSorted(([a], [b]) => b.localeCompare(a))
    .map(([timeBucket, items]) => ({ count: items.length, timeBucket }));

const fixtureOffset = (asset: FixtureAsset) =>
  asset.id === fixtureId("asset", 1) ? 12.75 : 0;

const bucketColumns = (assets: readonly FixtureAsset[]) => {
  const fileCreatedAt = assets.map((asset) =>
    DateTime.formatIso(
      DateTime.subtract(DateTime.makeUnsafe(asset.localDateTime), {
        minutes: fixtureOffset(asset) * 60,
      })
    ).slice(0, -1)
  );
  return {
    city: assets.map((asset) => asset.exifInfo.city),
    country: assets.map((asset) => asset.exifInfo.country),
    createdAt: fileCreatedAt,
    duration: assets.map((asset) => asset.duration),
    fileCreatedAt,
    id: assets.map((asset) => asset.id),
    isFavorite: assets.map(
      (asset) => asset.ownerId === fixtureUser && asset.isFavorite
    ),
    isImage: assets.map((asset) => asset.type === "IMAGE"),
    isTrashed: assets.map(() => false),
    livePhotoVideoId: assets.map(() => null),
    localOffsetHours: assets.map(fixtureOffset),
    ownerId: assets.map((asset) => asset.ownerId),
    projectionType: assets.map(() => null),
    ratio: assets.map(
      (asset) => Math.round((asset.width / asset.height) * 1000) / 1000
    ),
    thumbhash: assets.map((asset) => asset.thumbhash),
    visibility: assets.map(() => "timeline"),
  };
};

const timelineResponse = (
  method: string,
  url: URL,
  assets: readonly FixtureAsset[]
) => {
  if (method !== "GET") {
    return null;
  }
  if (url.pathname === "/api/timeline/buckets") {
    return json(bucketCounts(timelineAssets(assets, url.searchParams)));
  }
  if (url.pathname === "/api/timeline/bucket") {
    const key = url.searchParams.get("timeBucket");
    return json(
      bucketColumns(
        timelineAssets(assets, url.searchParams).filter(
          (asset) => `${bucketOf(asset)}T00:00:00.000Z` === key
        )
      )
    );
  }
  return null;
};

// Immich answers 400 to a change of someone else's asset.
const update = (asset: FixtureAsset, body: Body) => {
  if (asset.ownerId !== fixtureUser) {
    return json({}, 400);
  }
  asset.isFavorite = body.isFavorite ?? asset.isFavorite;
  return json(asset);
};

const fixtureMedia = (rendition: string, index: number, url: URL) => {
  if (rendition === "original" && url.searchParams.has("edited")) {
    return new Response(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=",
        "base64"
      ),
      { headers: { "content-type": "image/png" } }
    );
  }
  // The fixture video has no footage: players show their own empty state.
  if (rendition === "video/playback") {
    return new Response(new Uint8Array(), {
      headers: { "content-type": "video/mp4" },
    });
  }
  return new Response(picture(index), {
    headers: { "content-type": "image/svg+xml" },
  });
};

// Each layer build gets its own library, so favorites never leak between
// servers or tests.
const fixtureClient = () => {
  const assets = Array.from({ length: assetCount }, (_, i) => makeAsset(i));

  const search = (body: Body) => {
    const { albumIds, isFavorite, originalFileName } = body.filter ?? {};
    const members = albumIds && albumMembers.get(albumIds.any[0] ?? "");
    const found = assets.filter(
      (asset) =>
        (!albumIds || members?.includes(asset.id)) &&
        (!isFavorite || asset.isFavorite === isFavorite.eq) &&
        nameMatches(asset.originalFileName, originalFileName?.like)
    );
    const from = Number(body.cursor ?? 0);
    const items = found.slice(from, from + (body.size ?? assets.length));
    const next = from + items.length;
    return json({
      assets: {
        items,
        nextCursor: next < found.length ? String(next) : null,
      },
    });
  };

  const assetRoute = (method: string, url: URL, body: Body) => {
    const { id, rest } =
      /^\/api\/assets\/(?<id>[^/]+)(?:\/(?<rest>.+))?$/u.exec(url.pathname)
        ?.groups ?? {};
    const index = assets.findIndex((asset) => asset.id === id);
    const asset = assets[index];
    if (!asset) {
      return json({}, 404);
    }
    if (method === "PATCH") {
      return update(asset, body);
    }
    return rest === undefined ? json(asset) : fixtureMedia(rest, index, url);
  };

  const respond = (method: string, url: URL, body: Body) => {
    if (url.pathname === "/api/users/me") {
      return json({ id: fixtureUser });
    }
    if (url.pathname === "/api/search/metadata") {
      return search(body);
    }
    if (url.pathname === "/api/albums") {
      return json([...albumMembers.keys()].map(albumBody));
    }
    const album = url.pathname.replace("/api/albums/", "");
    if (albumMembers.has(album)) {
      return json(albumBody(album));
    }
    return (
      timelineResponse(method, url, assets) ?? assetRoute(method, url, body)
    );
  };

  return HttpClient.make((request: HttpClientRequest.HttpClientRequest, url) =>
    Effect.gen(function* () {
      const body =
        request.body._tag === "Uint8Array"
          ? yield* decodeFixtureBody(
              new TextDecoder().decode(request.body.body)
            ).pipe(Effect.orDie)
          : {};
      return HttpClientResponse.fromWeb(
        request,
        request.headers["x-api-key"] === fixtureApiKey
          ? respond(request.method, url, body)
          : json({}, 401)
      );
    })
  );
};

export const fixtureImmich = (apiKey = fixtureApiKey) =>
  Layer.sync(ImmichUpstream, () => ({
    apiKey: Redacted.make(apiKey),
    baseUrl: "http://immich.fixture",
    client: fixtureClient(),
  }));
