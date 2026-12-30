import { expect } from "playwright/test";
import type {
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";

const assetId = (index: number) =>
  `b0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const media = (index: number, rendition: string) =>
  `**/api/photos/immich/assets/${assetId(index)}/${rendition}`;

export const testPhotoMedia = <
  T extends PlaywrightTestArgs & PlaywrightTestOptions,
  W extends PlaywrightWorkerArgs &
    PlaywrightWorkerOptions & { readonly library: ConsoleServer },
>(
  test: TestType<T, W>
) => {
  test("visible thumbnails and previews recover, and grid retry never fetches originals", async ({
    library,
    page,
  }) => {
    let thumbnails = 0;
    let previews = 0;
    let originals = 0;
    let recovered = false;
    await page.route(media(1, "thumbnail"), (route) => {
      thumbnails += 1;
      return thumbnails === 1
        ? route.fulfill({ status: 404 })
        : route.fallback();
    });
    await page.route(media(2, "thumbnail"), (route) =>
      recovered ? route.fallback() : route.fulfill({ status: 502 })
    );
    await page.route(media(1, "preview"), (route) => {
      previews += 1;
      return previews === 1 ? route.fulfill({ status: 404 }) : route.fallback();
    });
    await page.route("**/assets/*/original**", (route) => {
      originals += 1;
      return route.abort();
    });
    await page.goto(`${library.url}/photos`);
    await expect(page.getByText("Loading photo…").first()).toBeVisible();
    const tiles = page.locator(".photos-grid-item");
    await expect(tiles.first().locator(".photos-rendition")).toHaveAttribute(
      "data-state",
      "ready"
    );
    expect(thumbnails).toBe(2);
    const retry = tiles.nth(1).getByRole("button", { name: "Retry photo" });
    await expect(retry).toBeVisible();
    recovered = true;
    await retry.click();
    await expect(tiles.nth(1).locator(".photos-rendition")).toHaveAttribute(
      "data-state",
      "ready"
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await tiles.first().locator(".photos-tile").click();
    await expect(
      page.getByRole("dialog").locator("img.photos-media")
    ).toBeVisible();
    expect(previews).toBe(2);
    expect(originals).toBe(0);
  });

  test("viewer uses only an eligible original and stops on corrupt data", async ({
    library,
    page,
  }) => {
    let originals = 0;
    await Promise.all(
      [1, 2, 4].map((index) =>
        page.route(media(index, "preview"), (route) =>
          route.fulfill({ status: 404 })
        )
      )
    );
    await page.route("**/assets/*/original?preview=true", (route) => {
      originals += 1;
      return route.request().url().includes(assetId(2))
        ? route.fulfill({ body: "corrupt", contentType: "image/png" })
        : route.fallback();
    });
    await page.goto(`${library.url}/photos`);
    const viewer = page.getByRole("dialog");
    await page.getByRole("button", { name: /^beach-morning-1\.jpg/u }).click();
    await expect(viewer.locator(".photos-rendition")).toHaveAttribute(
      "data-state",
      "ready"
    );
    expect(originals).toBe(1);
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByText("Photo unavailable.")).toBeVisible();
    await expect(
      viewer.getByRole("button", { name: "Retry photo" })
    ).toBeVisible();
    expect(originals).toBe(2);
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: /^birthday-candles-4\.jpg/u })
      .click();
    await expect(viewer.getByText("Photo unavailable.")).toBeVisible();
    await expect(
      viewer.getByRole("link", { name: "Download original" })
    ).toHaveCount(0);
    expect(originals).toBe(2);
  });

  test("stepping and closing cancel preview retries; denial never retries", async ({
    library,
    page,
  }) => {
    await page.clock.install();
    const requested: number[] = [];
    await Promise.all(
      (
        [
          [1, 404],
          [2, 401],
          [3, 403],
          [4, 404],
        ] as const
      ).map(([index, status]) =>
        page.route(media(index, "preview"), (route) => {
          requested.push(index);
          return route.fulfill({ status });
        })
      )
    );
    await page.goto(`${library.url}/photos`);
    const viewer = page.getByRole("dialog");
    await page.getByRole("button", { name: /^beach-morning-1\.jpg/u }).click();
    await expect.poll(() => [...requested]).toEqual([1]);
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByText("Photo access denied.")).toBeVisible();
    await page.clock.fastForward(2000);
    await expect(viewer.locator("img")).not.toHaveAttribute("src");
    await expect(
      viewer.getByRole("button", { name: "Retry photo" })
    ).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(viewer.getByText("Photo access denied.")).toBeVisible();
    await page.clock.fastForward(2000);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => [...requested]).toEqual([1, 2, 3, 4]);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await page.clock.fastForward(2000);
    expect(requested).toEqual([1, 2, 3, 4]);
  });
};
