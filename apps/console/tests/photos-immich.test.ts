import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { it } from "@effect/vitest";
import {
  AlbumDetail,
  AlbumList,
  AssetPage,
  PhotosStatus,
} from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { assert } from "vitest";

import {
  fixtureApiKey,
  fixtureId,
  fixtureImmich,
} from "../server/src/photos/immich-fixture.ts";
import { ImmichLive } from "../server/src/photos/immich-upstream.ts";
import { origin, photosApp, tailnet } from "./support/photos-app.ts";

const api = "/api/photos/immich";
const asset = fixtureId("asset", 2);
const album = fixtureId("album", 1);

const read = <S extends Schema.Top>(response: Response, schema: S) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema))
  );

const body = (response: Response) => Effect.promise(() => response.text());

const favorite = (value: string) => ({
  body: value,
  headers: { "content-type": "application/json" },
  method: "PUT",
});

it.effect("refuses everyone but the Photos owner on every route", () =>
  Effect.gen(function* () {
    const { handler, request } = yield* photosApp(fixtureImmich());
    for (const route of [
      "/status",
      "/assets",
      "/albums",
      `/albums/${album}`,
      `/assets/${asset}/thumbnail`,
      `/assets/${asset}/preview`,
      `/assets/${asset}/original`,
      `/assets/${asset}/video`,
    ]) {
      for (const login of [null, "other@example.invalid"]) {
        const denied = yield* request(`${api}${route}`, {}, login);
        assert.strictEqual(denied.status, 403, route);
        assert.strictEqual(
          denied.headers.get("cache-control"),
          "private, no-store"
        );
        assert.strictEqual(yield* body(denied), "");
      }
    }
    const write = yield* request(
      `${api}/assets/${asset}/favorite`,
      favorite('{"favorite":true}'),
      "other@example.invalid"
    );
    assert.strictEqual(write.status, 403);
    // A cross-site page cannot make the owner's browser write.
    const crossSite = yield* Effect.promise(() =>
      handler(
        new Request(`${origin}${api}/assets/${asset}/favorite`, {
          ...favorite('{"favorite":true}'),
          headers: {
            origin: "https://elsewhere.example.invalid",
            "sec-fetch-site": "cross-site",
            "tailscale-user-login": "owner@example.invalid",
          },
        })
      )
    );
    assert.strictEqual(crossSite.status, 403);
  })
);

it.effect("pages, searches and filters the library", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich());
    const list = (query: string) =>
      Effect.flatMap(request(`${api}/assets${query}`), (response) =>
        read(response, AssetPage)
      );
    const first = yield* list("");
    assert.strictEqual(first.items.length, 100);
    assert.strictEqual(first.nextCursor, "100");
    assert.strictEqual(first.items[0]?.camera, "Fixture Pocket 4");
    assert.strictEqual(first.items[0]?.place, "Lisbon, Portugal");
    assert.strictEqual(first.items[2]?.type, "video");
    const second = yield* list(`?cursor=${first.nextCursor}`);
    assert.strictEqual(second.items.length, 30);
    assert.strictEqual(second.nextCursor, null);
    const found = yield* list("?q=beach-morning-1.");
    assert.deepStrictEqual(
      found.items.map((item) => item.name),
      ["beach-morning-1.jpg"]
    );
    const favorites = yield* list("?favorite=true");
    assert.isTrue(favorites.items.every((item) => item.favorite));
    const members = yield* list(`?album=${album}`);
    assert.strictEqual(members.items.length, 5);
    const invalid = yield* request(`${api}/assets?album=../users`);
    assert.strictEqual(invalid.status, 400);
  })
);

it.effect("lists albums and reads one", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich());
    const list = yield* read(yield* request(`${api}/albums`), AlbumList);
    assert.deepStrictEqual(
      list.albums.map((item) => [item.name, item.count]),
      [
        ["Family", 5],
        ["Summer trips", 2],
        ["New album", 0],
      ]
    );
    const one = yield* read(
      yield* request(`${api}/albums/${album}`),
      AlbumDetail
    );
    assert.strictEqual(one.album.name, "Family");
    const missing = yield* request(`${api}/albums/${fixtureId("album", 9)}`);
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(yield* body(missing), '{"state":"not-found"}');
    assert.strictEqual((yield* request(`${api}/albums/not-an-id`)).status, 400);
  })
);

it.effect("streams media privately and never as a document", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich());
    for (const rendition of ["thumbnail", "preview", "original"]) {
      const response = yield* request(`${api}/assets/${asset}/${rendition}`);
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("content-type"), "image/svg+xml");
      assert.strictEqual(
        response.headers.get("cache-control"),
        "private, no-store"
      );
      assert.include(
        response.headers.get("content-security-policy") ?? "",
        "sandbox"
      );
      assert.strictEqual(
        response.headers.get("content-disposition"),
        rendition === "original" ? "attachment" : null
      );
      assert.include(yield* body(response), "<svg");
    }
    const video = yield* request(
      `${api}/assets/${fixtureId("asset", 3)}/video`
    );
    assert.strictEqual(video.headers.get("content-type"), "video/mp4");
  })
);

it.effect("toggles a favorite and rejects a malformed request", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich());
    const route = `${api}/assets/${asset}/favorite`;
    const names = Effect.flatMap(
      request(`${api}/assets?favorite=true`),
      (response) =>
        Effect.map(read(response, AssetPage), (page) =>
          page.items.map((item) => item.id)
        )
    );
    assert.notInclude(yield* names, asset);
    const saved = yield* request(route, favorite('{"favorite":true}'));
    assert.strictEqual(yield* body(saved), '{"favorite":true,"state":"ready"}');
    assert.include(yield* names, asset);
    yield* request(route, favorite('{"favorite":false}'));
    assert.notInclude(yield* names, asset);
    const bad = yield* request(route, favorite('{"favorite":"yes"}'));
    assert.strictEqual(bad.status, 400);
  })
);

const statusOf = (immich: typeof ImmichLive, config = {}) =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(immich, config);
    const status = yield* read(yield* request(`${api}/status`), PhotosStatus);
    const list = yield* request(`${api}/assets`);
    return [status.state, list.status, yield* body(list)] as const;
  });

it.effect("reports unconfigured, unreachable and refused as states", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* statusOf(ImmichLive), [
      "unconfigured",
      503,
      '{"state":"unconfigured"}',
    ]);
    assert.deepStrictEqual(
      yield* statusOf(ImmichLive, {
        CONSOLE_IMMICH_API_KEY: "key",
        CONSOLE_IMMICH_URL: "http://127.0.0.1:1",
      }),
      ["unreachable", 502, '{"state":"unreachable"}']
    );
    assert.deepStrictEqual(yield* statusOf(fixtureImmich("wrong")), [
      "rejected",
      502,
      '{"state":"rejected"}',
    ]);
  })
);

it.effect("names the tailnet only when the Immich link is enabled", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich(), {
      CONSOLE_PHOTOS_LINK: "true",
      CONSOLE_TAILNET_NAME: tailnet,
    });
    const status = yield* read(yield* request(`${api}/status`), PhotosStatus);
    assert.strictEqual(status.tailnet, "fixture");
  })
);

it.effect("sends the key only upstream and follows no redirect", () =>
  Effect.gen(function* () {
    const seen: [string, IncomingHttpHeaders][] = [];
    const server = createServer((incoming, response) => {
      seen.push([incoming.url ?? "", incoming.headers]);
      if (incoming.url === "/api/albums") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("[]");
        return;
      }
      response.writeHead(302, { location: "/elsewhere" });
      response.end();
    });
    server.listen(0, "127.0.0.1");
    yield* Effect.promise(() => once(server, "listening"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    const address = server.address();
    const port = typeof address === "object" ? address?.port : 0;
    const { request } = yield* photosApp(ImmichLive, {
      CONSOLE_IMMICH_API_KEY: fixtureApiKey,
      CONSOLE_IMMICH_URL: `http://127.0.0.1:${port}/`,
    });
    const list = yield* request(`${api}/albums`);
    assert.strictEqual(yield* body(list), '{"albums":[],"state":"ready"}');
    assert.notInclude([...list.headers].join("\n"), fixtureApiKey);
    const redirected = yield* request(`${api}/assets/${asset}/original`);
    assert.strictEqual(redirected.status, 502);
    assert.deepStrictEqual(
      seen.map(([url, headers]) => [url, headers["x-api-key"]]),
      [
        ["/api/albums", fixtureApiKey],
        [`/api/assets/${asset}/original`, fixtureApiKey],
      ]
    );
  })
);
