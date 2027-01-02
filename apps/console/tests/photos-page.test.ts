import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { TestHost, TestQuery } from "effect/ui/testing";
import { afterAll, assert, beforeAll, vi } from "vitest";

import {
  fixtureId,
  fixtureImmich,
} from "../server/src/photos/immich-fixture.ts";
import { ImmichLive } from "../server/src/photos/immich-upstream.ts";
import { PhotosPageLive } from "../web/src/photos/photos-page.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { origin, owner, photosApp, tailnet } from "./support/photos-app.ts";

beforeAll(() => {
  vi.stubGlobal("location", new URL(`${origin}/photos`));
});
afterAll(() => {
  vi.unstubAllGlobals();
});

// The page against the real proxy routes, signed in as `login`.
interface RenderOptions {
  readonly immich?: typeof ImmichLive;
  readonly login?: string;
  readonly config?: Readonly<Record<string, string>>;
}

const render = (
  search: Parameters<typeof AppRoute.Photos>[0],
  { immich = fixtureImmich(), login = owner, config = {} }: RenderOptions = {}
) =>
  Effect.gen(function* () {
    const { send } = yield* photosApp(immich, config);
    const fetch: typeof globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      return send(url.pathname + url.search, init, login);
    };
    return yield* Effect.gen(function* () {
      const root = yield* TestHost.mount(PhotosPageLive, {
        route: AppRoute.Photos(search),
      });
      yield* TestHost.settle;
      yield* TestClock.adjust("250 millis");
      yield* TestHost.settle;
      return root.text();
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(FetchHttpClient.Fetch, fetch),
          // The viewer and filters navigate; no test here presses them.
          Router.PatchSearch.toLayer(() =>
            Effect.succeed("navigated" as const)
          ),
          TestHost.layer(),
          TestQuery.layer()
        )
      )
    );
  });

it.effect(
  "shows the archive count and groups filename search results by capture day",
  () =>
    Effect.gen(function* () {
      const text = yield* render({});
      assert.include(text, "129 items");
      const search = yield* render({ search: { q: "garden" } });
      assert.include(search, "Sunday, 20 December 2026");
      assert.include(search, "Saturday, 12 December 2026");
      assert.notInclude(text, "Load more");
      assert.notInclude(text, "End of photos");
      assert.include(text, "Favorites only");
    })
);

it.effect("shows albums, then one album's photos under its name", () =>
  Effect.gen(function* () {
    const list = yield* render({ search: { view: "albums" } });
    assert.include(list, "Family");
    assert.include(list, "5 items");
    assert.include(list, "0 items");
    const one = yield* render({
      search: { album: fixtureId("album", 1) },
    });
    assert.include(one, "Family");
    assert.include(one, "5 items");
    assert.notInclude(one, "Load more");
    assert.notInclude(one, "End of photos");
  })
);

it.effect("explains empty results", () =>
  Effect.gen(function* () {
    assert.include(
      yield* render({ search: { q: "nothing-like-this" } }),
      "No matching photos."
    );
    assert.include(
      yield* render({ search: { album: fixtureId("album", 3) } }),
      "This album is empty."
    );
  })
);

it.effect("explains why there is no library to show", () =>
  Effect.gen(function* () {
    assert.include(
      yield* render({}, { immich: ImmichLive }),
      "Immich is not connected to the Console yet."
    );
    assert.include(
      yield* render({}, { immich: fixtureImmich("wrong") }),
      "Immich refused the Console's API key."
    );
    assert.include(
      yield* render({}, { login: "other@example.invalid" }),
      "This account is not the Photos owner."
    );
  })
);

it.effect("links to Immich only when the link is enabled", () =>
  Effect.gen(function* () {
    assert.notInclude(yield* render({}), "Open Immich");
    assert.include(
      yield* render(
        {},
        {
          config: {
            CONSOLE_PHOTOS_LINK: "true",
            CONSOLE_TAILNET_NAME: tailnet,
          },
        }
      ),
      "Open Immich"
    );
  })
);
