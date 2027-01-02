import { it } from "@effect/vitest";
import {
  AssetPage,
  photosApi,
  TimeBucketAssetsResponse,
  TimeBucketsResponse,
} from "@homelab/api/photos";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { assert } from "vitest";

import {
  fixtureId,
  fixtureImmich,
} from "../server/src/photos/immich-fixture.ts";
import { ImmichUpstream } from "../server/src/photos/immich-upstream.ts";
import { photosApp } from "./support/photos-app.ts";
import {
  bucketWithThumbhash,
  columnar,
  invalidBucketLists,
  invalidColumnarPayloads,
  invalidRequests,
  outlyingAsset,
  outlyingBuckets,
  searchWithThumbhash,
  thumbhashCases,
} from "./support/photos-bucket-payloads.ts";

const album = fixtureId("album", 1);
const december = "2026-12-01";
const bucket = `${photosApi}/bucket?timeBucket=${december}`;
const buckets = `${photosApi}/buckets`;
const read = <S extends Schema.Top>(response: Response, schema: S) => {
  assert.strictEqual(response.status, 200);
  assert.strictEqual(
    response.headers.get("cache-control"),
    "private, no-store"
  );
  return Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema))
  );
};

const upstream = (respond: (url: URL) => Response) =>
  Layer.succeed(ImmichUpstream, {
    apiKey: Redacted.make("fixture"),
    baseUrl: "http://immich.fixture",
    client: HttpClient.make((request, url) =>
      Effect.sync(() => HttpClientResponse.fromWeb(request, respond(url)))
    ),
  });

it.effect("keeps photos with rounded ratios and outlying offsets", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(upstream(outlyingAsset));
    const response = yield* request(bucket);
    const result = yield* read(response, TimeBucketAssetsResponse);
    assert.strictEqual(result.items[0]?.ratio, 0.25);
    assert.strictEqual(result.items[0]?.takenAt, "2026-12-31T13:15:00");
    const [, wide, narrow] = result.items;
    assert.deepStrictEqual([wide?.ratio, narrow?.ratio], [20, 0.05]);
    const index = yield* photosApp(
      upstream(() => Response.json(outlyingBuckets(december)))
    );
    const responseIndex = yield* index.request(buckets);
    const listing = yield* read(responseIndex, TimeBucketsResponse);
    const [supported] = listing.buckets;
    assert.strictEqual(listing.buckets.length, 1);
    assert.deepStrictEqual(supported, { count: 1, timeBucket: december });
    assert.strictEqual(listing.skippedBuckets, 2);
  })
);

it.effect(
  "counts the whole library and applies album and favorite filters",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(fixtureImmich());
      const counts = (query = "") =>
        Effect.flatMap(request(`${buckets}${query}`), (response) =>
          read(response, TimeBucketsResponse)
        );
      assert.deepStrictEqual((yield* counts()).buckets, [
        { count: 11, timeBucket: december },
        { count: 6, timeBucket: "2026-11-01" },
        { count: 112, timeBucket: "2026-10-01" },
      ]);
      assert.deepStrictEqual((yield* counts(`?album=${album}`)).buckets, [
        { count: 5, timeBucket: december },
      ]);
      assert.deepStrictEqual((yield* counts("?favorite=true")).buckets, [
        { count: 2, timeBucket: december },
        { count: 1, timeBucket: "2026-11-01" },
        { count: 16, timeBucket: "2026-10-01" },
      ]);
      assert.deepStrictEqual(
        (yield* counts(`?album=${fixtureId("album", 3)}`)).buckets,
        []
      );
    })
);

it.effect(
  "hydrates an old bucket directly and projects the album's columnar assets",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(fixtureImmich());
      const hydrate = (route: string) =>
        Effect.flatMap(request(route), (response) =>
          read(response, TimeBucketAssetsResponse)
        );
      const older = yield* hydrate(`${photosApi}/bucket?timeBucket=2026-10-01`);
      assert.strictEqual(older.timeBucket, "2026-10-01");
      assert.strictEqual(older.items.length, 112);
      const empty = yield* hydrate(`${photosApi}/bucket?timeBucket=2025-12-01`);
      assert.deepStrictEqual(empty.items, []);

      const result = yield* hydrate(`${bucket}&album=${album}`);
      assert.strictEqual(result.timeBucket, december);
      assert.strictEqual(result.items.length, 5);
      assert.deepStrictEqual(
        result.items.find((item) => item.id === fixtureId("asset", 1)),
        {
          durationMs: null,
          favorite: true,
          id: fixtureId("asset", 1),
          owned: true,
          place: "Lisbon, Portugal",
          ratio: 1.333,
          takenAt: "2026-12-20T10:59:00",
          thumbhash: "Y3gKJZZ3eHePeIiFd3iHeYePdfdY",
          type: "image",
        }
      );
      const video = result.items.find(
        (item) => item.id === fixtureId("asset", 3)
      );
      assert.strictEqual(video?.durationMs, 12_000);
      assert.strictEqual(video?.type, "video");
      assert.isNull(video?.thumbhash);
      assert.deepStrictEqual(
        result.items.filter((item) => !item.owned).map((item) => item.id),
        [fixtureId("asset", 5)]
      );
      assert.deepStrictEqual(
        (yield* hydrate(`${bucket}&album=${album}&favorite=true`)).items.map(
          (item) => item.id
        ),
        [fixtureId("asset", 1)]
      );
    })
);

it.effect("rejects invalid bucket queries before contacting Immich", () =>
  Effect.gen(function* () {
    let upstreamRequests = 0;
    const { request } = yield* photosApp(
      upstream(() => {
        upstreamRequests += 1;
        return Response.json({}, { status: 500 });
      })
    );
    for (const route of [
      `${photosApi}/bucket`,
      `${photosApi}/bucket?timeBucket=2026-12`,
      `${photosApi}/bucket?timeBucket=2026-12-01T00:00:00.000Z`,
      ...invalidRequests.map((query) => `${photosApi}/bucket${query}`),
      `${bucket}&album=invalid`,
      `${buckets}?favorite=false`,
      `${buckets}?album=invalid`,
    ]) {
      const response = yield* request(route);
      assert.strictEqual(response.status, 400, route);
    }
    assert.strictEqual(upstreamRequests, 0);
  })
);

it.effect(
  "sends the pinned Immich query parameters and maps upstream failures",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(
        upstream((url) => {
          if (url.pathname === "/api/users/me") {
            return Response.json({ id: "user" });
          }
          if (url.pathname === "/api/timeline/bucket") {
            assert.deepStrictEqual(Object.fromEntries(url.searchParams), {
              albumId: album,
              isFavorite: "true",
              isTrashed: "false",
              timeBucket: `${december}T00:00:00.000Z`,
            });
          } else {
            assert.strictEqual(url.pathname, "/api/timeline/buckets");
            assert.deepStrictEqual(Object.fromEntries(url.searchParams), {
              isTrashed: "false",
              visibility: "timeline",
            });
          }
          return Response.json({}, { status: 500 });
        })
      );
      for (const route of [buckets, `${bucket}&album=${album}&favorite=true`]) {
        const response = yield* request(route);
        assert.strictEqual(response.status, 502);
        assert.strictEqual(
          response.headers.get("cache-control"),
          "private, no-store"
        );
        assert.deepStrictEqual(yield* Effect.promise(() => response.json()), {
          state: "unreachable",
        });
      }
    })
);

it.effect(
  "decodes missing location columns and a negative offset across years",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(
        upstream((url) =>
          Response.json(
            url.pathname === "/api/users/me" ? { id: "user" } : columnar
          )
        )
      );
      const result = yield* read(
        yield* request(bucket),
        TimeBucketAssetsResponse
      );
      assert.strictEqual(result.items[0]?.takenAt, "2026-12-31T23:45:00");
      assert.isNull(result.items[0]?.place);
    })
);

it.effect(
  "rejects invalid upstream month keys, counts, and asset columns as gateway errors",
  () =>
    Effect.gen(function* () {
      const malformed = [
        ...invalidBucketLists.map((payload) => ({
          body: JSON.stringify(payload),
          route: buckets,
        })),
        ...invalidColumnarPayloads.map((body) => ({ body, route: bucket })),
      ];
      for (const { body, route } of malformed) {
        const { request } = yield* photosApp(
          upstream(({ pathname }) =>
            pathname === "/api/users/me"
              ? Response.json({ id: "user" })
              : new Response(body)
          )
        );
        const response = yield* request(route);
        assert.strictEqual(response.status, 502, body);
        assert.deepStrictEqual(yield* Effect.promise(() => response.json()), {
          state: "unreachable",
        });
      }
    })
);

it.effect("drops invalid ThumbHash values without rejecting photos", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(
      upstream(({ pathname }) => {
        if (pathname === "/api/users/me") {
          return Response.json({ id: "user" });
        }
        return Response.json(
          pathname === "/api/search/metadata"
            ? searchWithThumbhash()
            : bucketWithThumbhash()
        );
      })
    );
    const search = yield* read(
      yield* request(`${photosApi}/assets`),
      AssetPage
    );
    const month = yield* read(yield* request(bucket), TimeBucketAssetsResponse);
    const expected = thumbhashCases.map((value, index) =>
      index < 3 ? value : null
    );
    assert.deepStrictEqual(
      search.items.map(({ thumbhash }) => thumbhash),
      expected
    );
    assert.deepStrictEqual(
      month.items.map(({ thumbhash }) => thumbhash),
      expected
    );
  })
);
