import { gzipSync } from "node:zlib";

import { it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { assert } from "vitest";

import { measureBundle } from "../perf/bundle.ts";
import { decodeBundleManifestSync } from "../perf/decode.ts";

const bytes = (value: string) => Buffer.from(value);

it.effect(
  "synchronously decodes the production manifest for browser checks",
  () =>
    Effect.sync(() => {
      assert.deepEqual(
        decodeBundleManifestSync(
          '{"src/gallery/route.ts":{"file":"assets/gallery.js"}}'
        ),
        { "src/gallery/route.ts": { file: "assets/gallery.js" } }
      );
    })
);

it.effect(
  "measures each initial JS file once across static imports and cycles",
  () =>
    measureBundle(
      {
        "index.html": { file: "assets/entry.js", imports: ["shared", "cycle"] },
        shared: { file: "assets/shared.js", imports: ["cycle"] },
        cycle: { file: "assets/shared.js", imports: ["shared"] },
        gallery: { file: "assets/gallery.js" },
      },
      new Map([
        ["assets/entry.js", bytes("entry")],
        ["assets/shared.js", bytes("shared")],
        ["assets/gallery.js", bytes("gallery")],
        ["assets/orphan.js", bytes("orphan")],
      ])
    ).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          assert.deepEqual(result.initialJavascriptFiles, [
            "assets/entry.js",
            "assets/shared.js",
          ]);
          assert.equal(
            result.initialJavascriptGzipBytes,
            gzipSync(bytes("entry")).length + gzipSync(bytes("shared")).length
          );
          assert.equal(result.allJavascriptRawBytes, 5 + 6 + 7 + 6);
        })
      )
    )
);

it.effect("rejects a missing static import entry", () =>
  Effect.result(
    measureBundle(
      { "index.html": { file: "assets/entry.js", imports: ["missing"] } },
      new Map([["assets/entry.js", bytes("entry")]])
    )
  ).pipe(
    Effect.tap((result) =>
      assertFailure(result, /No Vite manifest entry for missing/u)
    )
  )
);

it.effect("rejects manifest JS files absent from emitted output", () =>
  Effect.result(
    measureBundle(
      {
        "index.html": { file: "assets/entry.js" },
        lazy: { file: "assets/lazy.js" },
      },
      new Map([["assets/entry.js", bytes("entry")]])
    )
  ).pipe(
    Effect.tap((result) =>
      assertFailure(
        result,
        /manifest references missing JavaScript file assets\/lazy.js/u
      )
    )
  )
);

it.effect("rejects an initial manifest file missing from emitted output", () =>
  Effect.result(
    measureBundle({ "index.html": { file: "assets/entry.js" } }, new Map())
  ).pipe(
    Effect.tap((result) =>
      assertFailure(
        result,
        /manifest references missing JavaScript file assets\/entry.js/u
      )
    )
  )
);

const assertFailure = <E extends { readonly message: string }>(
  result: Result.Result<unknown, E>,
  pattern: RegExp
) =>
  Effect.sync(() => {
    assert.isTrue(Result.isFailure(result));
    if (Result.isFailure(result)) {
      assert.match(result.failure.message, pattern);
    }
  });
