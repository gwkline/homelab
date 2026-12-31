import { expect } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test as base } from "../parity/harness.ts";
import { exerciseScaleArchive } from "./photos-scale-journey.ts";
import { anchorOnHydration, crossMonthViewer } from "./photos-scale.ts";

const fixturePhoto = (id: number) =>
  `[data-photo-id="b0000000-0000-4000-8000-${String(id).padStart(12, "0")}"]`;

// A console of its own: the shared one has no Photos owner.
const test = base.extend<object, { readonly library: ConsoleServer }>({
  library: [
    async ({ browserName: _browserName }, use) => {
      const { env } = process;
      const previous = env.CONSOLE_PHOTOS_OWNER;
      env.CONSOLE_PHOTOS_OWNER = "fixture";
      // The server inherits the environment as it is spawned.
      const starting = startConsole();
      if (previous === undefined) {
        delete env.CONSOLE_PHOTOS_OWNER;
      } else {
        env.CONSOLE_PHOTOS_OWNER = previous;
      }
      const server = await starting;
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
});

test("browses, views, favorites and searches the library", async ({
  library,
  page,
}) => {
  await page.goto(`${library.url}/photos`);
  const tiles = page.locator(".photos-tile");
  await expect(tiles.first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Sunday, 20 December 2026" })
  ).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".photos-image")
        .first()
        .evaluate((image: HTMLImageElement) => image.naturalWidth)
    )
    .toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);

  const second = page.locator(fixturePhoto(2));
  await second.click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toHaveAccessibleName("garden-lunch-2.jpg");
  await expect(viewer).toContainText("Utrecht, Netherlands");
  await page.keyboard.press("ArrowRight");
  await expect(viewer).toHaveAccessibleName("mountain-trail-3.mp4");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer).toHaveAccessibleName("garden-lunch-2.jpg");
  await viewer.getByRole("button", { name: "Add to favorites" }).click();
  await expect(
    viewer.getByRole("button", { name: "Remove from favorites" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(second).toBeFocused();

  await page.getByRole("button", { name: "Favorites only" }).click();
  await expect(second).toBeVisible();
  await expect(page).toHaveURL(/favorite=true/u);
  // Removing the open photo from the filtered list keeps the viewer usable.
  await second.click();
  await viewer.getByRole("button", { name: "Remove from favorites" }).click();
  await expect(second).toHaveCount(0);
  await expect(viewer).toHaveAccessibleName("garden-lunch-2.jpg");
  await page.keyboard.press("ArrowRight");
  await expect(viewer).not.toHaveAccessibleName("garden-lunch-2.jpg");
  await viewer.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Favorites only" }).click();
  await page.getByLabel("Search by file name").fill("beach-morning-1.");
  await expect(tiles).toHaveCount(1);

  await page.getByRole("link", { name: "Albums" }).click();
  await page.getByRole("link", { name: /Family/u }).click();
  await expect(tiles).toHaveCount(5);
  await expect(page.getByRole("heading", { name: "Family" })).toBeVisible();

  // Someone else's photo in the album cannot be favorited.
  await page.locator(fixturePhoto(5)).click();
  await expect(viewer).toContainText("Only the person who added this");
  await expect(viewer.getByRole("button", { name: /favorites$/u })).toHaveCount(
    0
  );
});

for (const width of [390, 1440]) {
  test(`scrolling for older photos recovers from a failed page at ${width}`, async ({
    library,
    page,
  }, info) => {
    await page.setViewportSize({ height: 900, width });
    const fail = Promise.withResolvers<null>();
    let nextPages = 0;
    await page.route("**/api/photos/immich/assets?*", async (route) => {
      if (new URL(route.request().url()).searchParams.has("cursor")) {
        nextPages += 1;
        if (nextPages === 1) {
          await fail.promise;
          await route.fulfill({ json: { state: "unreachable" }, status: 502 });
          return;
        }
      }
      await route.fallback();
    });
    await page.goto(`${library.url}/photos?q=.`);
    const tiles = page.locator(".photos-tile");
    const moreButton = page.getByRole("button", { name: "Load more" });
    const retry = page.getByRole("button", { name: "Retry" });
    const end = page.getByText("End of photos", { exact: true });
    await expect(tiles).toHaveCount(100);
    await expect(moreButton).toHaveCount(0);
    await expect(end).toHaveCount(0);
    expect(nextPages).toBe(0);

    await test
      .step("keeps the current photos visible while loading", async () => {
        await tiles.last().scrollIntoViewIfNeeded();
        await expect(page.getByText("Loading more photos…")).toBeVisible();
        await expect(tiles).toHaveCount(100);
        await expect(retry).toHaveCount(0);
        await expect(end).toHaveCount(0);
      })
      .finally(() => fail.resolve(null));

    const error = page.getByText("More photos could not be loaded.");
    await expect(error).toBeVisible();
    await expect(end).toHaveCount(0);
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport();
    expect(nextPages).toBe(1);
    await page.screenshot({ path: info.outputPath("pagination-retry.png") });
    await retry.click();
    await expect(tiles).toHaveCount(130);
    await expect(end).toBeVisible();
    await expect(error).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(moreButton).toHaveCount(0);
    expect(nextPages).toBe(2);
    await page.screenshot({
      path: info.outputPath("pagination-recovered.png"),
    });
  });
}

test("losing owner access clears the open photo and stops library requests", async ({
  library,
  page,
}) => {
  await page.clock.install();
  let owner = true;
  let statusCalls = 0;
  let deniedRequests = 0;
  await page.route("**/api/photos/immich/**", (route) => {
    if (route.request().url().endsWith("/status")) {
      statusCalls += 1;
      return owner ? route.fallback() : route.fulfill({ status: 403 });
    }
    if (!owner) {
      deniedRequests += 1;
    }
    return route.fallback();
  });
  await page.goto(`${library.url}/photos`);
  await page.locator(fixturePhoto(2)).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  owner = false;
  await page.clock.fastForward(61_000);
  await expect(
    page.getByText("This account is not the Photos owner.")
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".photos-tile")).toHaveCount(0);
  await page.clock.fastForward(125_000);
  expect(statusCalls).toBe(2);
  expect(deniedRequests).toBe(0);
});

test("an owner gets a next step when Immich is unreachable", async ({
  library,
  page,
}) => {
  await page.route("**/api/photos/immich/status", (route) =>
    route.fulfill({ json: { state: "unreachable", tailnet: null } })
  );
  await page.goto(`${library.url}/photos`);
  await expect(page.getByText(/Check the Photos app in Apps/u)).toBeVisible();
  await expect(page.locator(".photos-tile")).toHaveCount(0);
});

test("steps across unloaded months in the viewer, including retry", ({
  library,
  page,
}) => crossMonthViewer(page, library.url));

test("anchors a month while a bucket above it finishes loading", ({
  library,
  page,
}) => anchorOnHydration(page, library.url));

for (const width of [390, 1440]) {
  test(`zooms and scrubs a 100,800-photo archive at ${width}px`, async ({
    library,
    page,
  }, info) => {
    await exerciseScaleArchive(page, library.url, width, info);
  });

  test(`recovers a slow failed month at ${width}px`, async ({
    library,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width });
    const fail = Promise.withResolvers<null>();
    let requests = 0;
    await page.route("**/api/photos/immich/bucket?*", async (route) => {
      if (
        new URL(route.request().url()).searchParams.get("timeBucket") ===
        "2026-12-01"
      ) {
        requests += 1;
        if (requests === 1) {
          await fail.promise;
          await route.fulfill({ json: { state: "unreachable" }, status: 502 });
          return;
        }
      }
      await route.fallback();
    });
    await page.goto(`${library.url}/photos`);
    const month = page.locator('[data-month="2026-12-01"]');
    await expect(month.getByRole("status"))
      .toContainText("Loading photos…")
      .finally(() => fail.resolve(null));
    await expect(
      month.getByText("Photos from this month could not be loaded.")
    ).toBeVisible();
    expect(requests).toBe(1);
    await month.getByRole("button", { name: "Retry" }).click();
    await expect(month.locator(".photos-tile").first()).toBeVisible();
    await expect(month.getByRole("button", { name: "Retry" })).toHaveCount(0);
    expect(requests).toBe(2);
  });
}

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`Photos library fits in ${theme} at ${width}`, async ({
      library,
      page,
    }, info) => {
      await page.setViewportSize({ height: 900, width });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${library.url}/photos`);
      const shell = page.locator(".shell");
      if ((await shell.getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(shell).toHaveAttribute("data-theme", theme);
      await expect(page.locator(".photos-tile").first()).toBeVisible();
      const overflow = () =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth
        );
      expect(await overflow()).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath("timeline.png") });
      await page.locator(".photos-tile").first().click();
      await expect(page.getByRole("dialog")).toContainText("Dimensions");
      await expect
        .poll(() =>
          page
            .locator("img.photos-media")
            .evaluate((image: HTMLImageElement) => image.naturalWidth)
        )
        .toBeGreaterThan(0);
      expect(await overflow()).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath("viewer.png") });
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: "Albums" }).click();
      await expect(page.locator(".photos-album")).toHaveCount(3);
      expect(await overflow()).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath("albums.png") });
    });
  }
}
