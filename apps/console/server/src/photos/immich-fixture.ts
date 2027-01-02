// A small in-memory Immich for dev and tests. It answers the v4 routes the
// proxy calls, so the real proxy code runs unchanged against it.
import { DateTime, Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";

import { decodeFixtureBody } from "./immich-decode.ts";
import { ImmichUpstream } from "./immich-upstream.ts";

export const fixtureApiKey = "fixture-immich-key";

export const fixtureId = (kind: "album" | "asset", n: number) =>
  `${kind === "album" ? "a" : "b"}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const fixtureUser = "c0000000-0000-4000-8000-000000000001";
// Added to a shared album by someone else, so its owner alone may change it.
const othersAsset = fixtureId("asset", 5);

const subjects = [
  ["beach-morning", "Lisbon", "Portugal", "Y3gKJZZ3eHePeIiFd3iHeYePdfdY"],
  ["garden-lunch", "Utrecht", "Netherlands", "48gJNYx3eHePeIeFeHiHeYePhQin"],
  ["mountain-trail", "Chamonix", "France", "o6cJTY53eHePd4iFeHiHeYhwigin"],
  [
    "birthday-candles",
    "Austin",
    "United States",
    "oQkKPY53eHePd4eFeHiHeXePdfhY",
  ],
] as const;

const days = ["2026-12-20", "2026-12-12", "2026-11-28", "2026-10-03"];

// Enough items for a second page.
const assetCount = 130;

const makeAsset = (index: number) => {
  const [subject, city, country, thumbhash] =
    subjects[index % subjects.length] ?? subjects[0];
  const video = index === 2;
  const day = days[Math.min(Math.floor(index / 6), days.length - 1)];
  const minute = String(59 - (index % 60)).padStart(2, "0");
  return {
    duration: video ? 12_000 : null,
    exifInfo: {
      city,
      country,
      description: index === 0 ? "First light over the water" : null,
      exposureTime: "1/250",
      fNumber: 1.8,
      fileSizeInByte: 2_400_000 + index * 1000,
      iso: 100,
      make: "Fixture",
      model: "Pocket 4",
    },
    height: 900,
    id: fixtureId("asset", index + 1),
    isEdited: index === 3,
    isFavorite: index % 7 === 0,
    localDateTime: `${day}T10:${minute}:00.000Z`,
    originalFileName: `${subject}-${index + 1}.${video ? "mp4" : "jpg"}`,
    originalMimeType: video ? "video/mp4" : "image/jpeg",
    ownerId:
      fixtureId("asset", index + 1) === othersAsset
        ? "c0000000-0000-4000-8000-000000000002"
        : fixtureUser,
    thumbhash: video ? null : thumbhash,
    type: video ? "VIDEO" : "IMAGE",
    width: 1200,
  };
};

const albumMembers = new Map([
  [fixtureId("album", 1), [1, 2, 3, 5, 9].map((n) => fixtureId("asset", n))],
  [fixtureId("album", 2), [4, 8].map((n) => fixtureId("asset", n))],
  [fixtureId("album", 3), []],
]);

const albumNames = ["Family", "Summer trips", "New album"];

const albumBody = (id: string) => {
  const index = [...albumMembers.keys()].indexOf(id);
  const members = albumMembers.get(id) ?? [];
  return {
    albumName: albumNames[index],
    albumThumbnailAssetId: members[0] ?? null,
    assetCount: members.length,
    description: index === 0 ? "Pictures everyone added" : "",
    id,
    ...(members.length === 0
      ? {}
      : {
          endDate: "2026-12-20T10:00:00.000Z",
          startDate: "2026-10-03T10:00:00.000Z",
        }),
  };
};

const picture = (index: number) => {
  const hue = (index * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 900" width="1200" height="900"><rect width="1200" height="900" fill="hsl(${hue},55%,62%)"/><circle cx="900" cy="230" r="110" fill="hsl(${(hue + 40) % 360},80%,82%)"/><path d="M0 720 330 390l240 250 190-170 440 430H0z" fill="hsl(${(hue + 200) % 360},35%,32%)"/><text x="60" y="110" font-family="sans-serif" font-size="72" fill="#111">Fixture ${index + 1}</text></svg>`;
};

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

type FixtureAsset = ReturnType<typeof makeAsset>;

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

// Each layer build gets its own library, so favorites never leak between servers or tests.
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
