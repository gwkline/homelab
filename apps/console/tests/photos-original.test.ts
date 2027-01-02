// The original is the one rendition that can differ from what Immich shows:
// an edited photo's original is the unedited file, so it is never served.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import {
  fixtureId,
  fixtureImmich,
} from "../server/src/photos/immich-fixture.ts";
import { photosApp } from "./support/photos-app.ts";

const api = "/api/photos/immich";

const body = (response: Response) => Effect.promise(() => response.text());

it.effect(
  "blocks edited originals in both modes and preserves unedited downloads",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(fixtureImmich());
      const original = (index: number, suffix = "?preview=true") =>
        request(`${api}/assets/${fixtureId("asset", index)}/original${suffix}`);
      const image = yield* original(1);
      assert.strictEqual(image.status, 200);
      assert.strictEqual(image.headers.get("content-type"), "image/png");
      assert.strictEqual(
        image.headers.get("content-disposition"),
        "attachment"
      );
      assert.strictEqual((yield* original(3)).status, 415);
      assert.strictEqual((yield* original(999)).status, 404);
      for (const suffix of ["", "?preview=true", "?preview=false"]) {
        const edited = yield* original(4, suffix);
        assert.strictEqual(edited.status, 415);
        assert.strictEqual(yield* body(edited), "");
        assert.strictEqual(
          edited.headers.get("cache-control"),
          "private, no-store"
        );
      }
      const download = yield* original(1, "");
      assert.strictEqual(download.status, 200);
      assert.strictEqual(
        download.headers.get("content-disposition"),
        "attachment"
      );
      assert.include(yield* body(download), "<svg");
    })
);
