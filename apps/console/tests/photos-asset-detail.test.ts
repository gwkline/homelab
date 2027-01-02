import { it } from "@effect/vitest";
import { PhotoAsset, PhotosProblem, photosApi } from "@homelab/api/photos";
import { Effect, Schema } from "effect";
import { assert } from "vitest";

import {
  fixtureId,
  fixtureImmich,
} from "../server/src/photos/immich-fixture.ts";
import { photosApp } from "./support/photos-app.ts";

const asset = fixtureId("asset", 2);
const read = <S extends Schema.Top>(response: Response, schema: S) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema))
  );

it.effect(
  "returns private asset details and handles invalid or missing assets",
  () =>
    Effect.gen(function* () {
      const { request } = yield* photosApp(fixtureImmich());
      const response = yield* request(`${photosApi}/assets/${asset}`);
      assert.strictEqual(response.status, 200);
      assert.strictEqual(
        response.headers.get("cache-control"),
        "private, no-store"
      );
      const detail = yield* read(response, PhotoAsset);
      assert.strictEqual(detail.id, asset);
      assert.strictEqual(detail.name, "garden-lunch-2.jpg");
      assert.strictEqual(detail.camera, "Fixture Pocket 4");
      assert.strictEqual(detail.thumbhash, "48gJNYx3eHePeIeFeHiHeYePhQin");

      const invalid = yield* request(`${photosApi}/assets/not-a-uuid`);
      assert.strictEqual(invalid.status, 400);
      const missing = yield* request(
        `${photosApi}/assets/${fixtureId("asset", 1000)}`
      );
      assert.strictEqual(missing.status, 404);
      assert.deepStrictEqual(yield* read(missing, PhotosProblem), {
        state: "not-found",
      });
    })
);

it.effect("returns a gateway error when Immich rejects asset detail", () =>
  Effect.gen(function* () {
    const { request } = yield* photosApp(fixtureImmich("wrong"));
    const response = yield* request(`${photosApi}/assets/${asset}`);
    assert.strictEqual(response.status, 502);
    assert.deepStrictEqual(yield* read(response, PhotosProblem), {
      state: "rejected",
    });
  })
);
