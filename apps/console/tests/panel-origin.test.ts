import { it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { assert } from "vitest";

import { normalizePanelOrigin } from "../panel-origin.ts";

it.effect("leaves the panel origin optional", () =>
  Effect.all([normalizePanelOrigin(), normalizePanelOrigin("")]).pipe(
    Effect.tap((origins) =>
      Effect.sync(() => assert.deepEqual(origins, ["", ""]))
    )
  )
);

it.effect("normalizes a bare HTTPS origin", () =>
  normalizePanelOrigin("https://Console.Example:443/").pipe(
    Effect.tap((origin) =>
      Effect.sync(() => assert.equal(origin, "https://console.example"))
    )
  )
);

for (const value of [
  "not a url",
  "http://console.example",
  "https://user:pass@console.example",
  "https://console.example/path",
  "https://console.example?next=/",
  "https://console.example/#fragment",
  " https://console.example",
]) {
  it.effect(`rejects non-origin VITE_PANEL_ORIGIN value ${value}`, () =>
    Effect.result(normalizePanelOrigin(value)).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          assert.isTrue(Result.isFailure(result));
          if (Result.isFailure(result)) {
            assert.match(result.failure.message, /bare HTTPS origin/u);
          }
        })
      )
    )
  );
}
