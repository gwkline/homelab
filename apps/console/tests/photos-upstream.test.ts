import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, RequestListener } from "node:http";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import {
  fixtureApiKey,
  fixtureId,
} from "../server/src/photos/immich-fixture.ts";
import { ImmichLive } from "../server/src/photos/immich-upstream.ts";
import { photosApp } from "./support/photos-app.ts";

const api = "/api/photos/immich";
const asset = fixtureId("asset", 2);
const album = fixtureId("album", 1);

const body = (response: Response) => Effect.promise(() => response.text());

// A stand-in Immich on a real socket, for what only the wire can show.
const upstream = (handle: RequestListener) =>
  Effect.gen(function* () {
    const server = createServer(handle);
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
    return yield* photosApp(ImmichLive, {
      CONSOLE_IMMICH_API_KEY: fixtureApiKey,
      CONSOLE_IMMICH_URL: `http://127.0.0.1:${port}/`,
    });
  });

it.effect("pages Immich by cursor with the structured search only", () =>
  Effect.gen(function* () {
    const searches: string[] = [];
    const { request } = yield* upstream((incoming, response) => {
      let sent = "";
      incoming.on("data", (chunk) => {
        sent += String(chunk);
      });
      incoming.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        if (incoming.url === "/api/users/me") {
          response.end('{"id":"me"}');
          return;
        }
        searches.push(sent);
        response.end('{"assets":{"items":[],"nextCursor":"more"}}');
      });
    });
    const first = yield* request(`${api}/assets`);
    assert.strictEqual(
      yield* body(first),
      '{"items":[],"nextCursor":"more","state":"ready"}'
    );
    yield* request(
      `${api}/assets?cursor=more&favorite=true&q=beach&album=${album}`
    );
    const order = '"orderBy":{"direction":"desc","field":"localDateTime"}';
    assert.deepStrictEqual(searches, [
      `{"filter":{"trashedAt":{"eq":null},"visibility":{"eq":"timeline"}},${order},"size":100,"withExif":true}`,
      `{"filter":{"trashedAt":{"eq":null},"originalFileName":{"like":"beach"},"isFavorite":{"eq":true},"albumIds":{"any":["${album}"]}},${order},"size":100,"withExif":true,"cursor":"more"}`,
    ]);
  })
);

it.effect("shows the library to a key that may not read its user", () =>
  Effect.gen(function* () {
    const { request } = yield* upstream((incoming, response) => {
      const forbidden = incoming.url === "/api/users/me";
      response.writeHead(forbidden ? 403 : 200, {
        "content-type": "application/json",
      });
      if (incoming.url === "/api/albums") {
        response.end("[]");
        return;
      }
      response.end(
        '{"assets":{"items":[{"duration":null,"id":"a","isFavorite":false,"localDateTime":"2026-12-20T10:00:00.000Z","originalFileName":"a.jpg","ownerId":"someone","type":"IMAGE","height":1,"width":1}],"nextCursor":null}}'
      );
    });
    const status = yield* request(`${api}/status`);
    assert.include(yield* body(status), '"state":"ready"');
    const list = yield* request(`${api}/assets`);
    assert.strictEqual(list.status, 200);
    const assets = yield* body(list);
    assert.include(assets, '"owned":true');
    assert.include(assets, '"thumbhash":null');
    const albums = yield* request(`${api}/albums`);
    assert.strictEqual(yield* body(albums), '{"albums":[],"state":"ready"}');
  })
);

it.effect("does not fetch originals without an explicit edit state", () =>
  Effect.gen(function* () {
    const paths: string[] = [];
    const { request } = yield* upstream((incoming, response) => {
      paths.push(incoming.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"originalMimeType":"image/jpeg","type":"IMAGE"}');
    });
    const path = `${api}/assets/${asset}/original`;
    for (const suffix of ["", "?preview=true"]) {
      const response = yield* request(`${path}${suffix}`);
      assert.strictEqual(response.status, 415);
      assert.strictEqual(yield* body(response), "");
    }
    const metadata = `/api/assets/${asset}`;
    assert.deepStrictEqual(paths, [metadata, metadata]);
  })
);

it.effect("sends the key only upstream and follows no redirect", () =>
  Effect.gen(function* () {
    const seen: [string, IncomingHttpHeaders][] = [];
    const { request } = yield* upstream((incoming, response) => {
      seen.push([incoming.url ?? "", incoming.headers]);
      if (incoming.url === "/api/albums") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("[]");
        return;
      }
      if (incoming.url === `/api/assets/${asset}`) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"isEdited":false,"type":"IMAGE"}');
        return;
      }
      response.writeHead(302, { location: "/elsewhere" });
      response.end();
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
        [`/api/assets/${asset}`, fixtureApiKey],
        [`/api/assets/${asset}/original`, fixtureApiKey],
      ]
    );
  })
);
