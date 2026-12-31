import { expect } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test as base } from "../parity/harness.ts";
import {
  crossMonthViewer,
  scaleArchive,
  scrollMetrics,
} from "./photos-scale.ts";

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

for (const width of [390, 1440]) {
  test(`zooms and scrubs a 100,800-photo archive at ${width}px`, async ({
    library,
    page,
  }, info) => {
    await page.setViewportSize({ height: 900, width });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const requested = await scaleArchive(page);
    await page.goto(`${library.url}/photos`);
    if (width === 1440) {
      await page.getByRole("button", { exact: true, name: "Panel" }).click();
    }
    await expect(page.getByText("100,800 items")).toBeVisible();
    const timeline = page.getByRole("region", {
      name: "Photo archive timeline",
    });
    const tiles = timeline.locator(".photos-tile");
    await expect(tiles.first()).toBeVisible();
    await page.getByRole("button", { exact: true, name: "Years" }).click();
    await expect(timeline).toHaveAttribute("data-zoom", "years");
    await expect(
      timeline.getByRole("button", { name: /2026.*10,080 items/u })
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("archive-years.png") });
    await timeline.getByRole("button", { name: /2026.*10,080 items/u }).click();
    await expect(timeline).toHaveAttribute("data-zoom", "months");
    await page.screenshot({ path: info.outputPath("archive-months.png") });
    const date = page.getByRole("slider", { name: "Jump to date" });
    await date.press("ArrowRight");
    await expect(date).toHaveAttribute("aria-valuetext", "November 2026");
    await date.press("ArrowLeft");
    await expect(date).toHaveAttribute("aria-valuetext", "December 2026");
    await timeline.getByRole("button", { name: /December 2026/u }).click();
    await expect(timeline).toHaveAttribute("data-zoom", "days");
    await page.keyboard.press("+");
    await expect(timeline).toHaveAttribute("data-zoom", "cozy");
    await timeline.focus();
    await tiles.first().hover();
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await expect(timeline).toHaveAttribute("data-zoom", "dense");
    await page.keyboard.press("0");
    await expect(timeline).toHaveAttribute("data-zoom", "days");

    const before = requested.length;
    const scrubber = page.getByRole("slider", { name: "Jump to date" });
    await scrubber.press("End");
    await expect(timeline).toHaveAttribute("data-active-month", "2017-01-01");
    await expect(
      page.getByRole("combobox", { name: "Go to month or year" })
    ).toHaveValue("2017-01-01");
    await expect(
      timeline.locator('[data-month="2017-01-01"] .photos-tile').first()
    ).toBeAttached();
    const jump = requested.slice(before);
    expect(jump).toContain("2017-01-01");
    expect(
      jump.every((month) => ["2017-01-01", "2017-02-01"].includes(month))
    ).toBe(true);
    await scrubber.hover();
    await page.screenshot({ path: info.outputPath("archive-timeline.png") });
    await scrollMetrics(page, timeline, width);
    await scrubber.press("Home");
    await expect(scrubber).toHaveAttribute("aria-valuetext", "December 2026");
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
