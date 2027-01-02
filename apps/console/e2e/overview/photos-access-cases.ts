import { expect } from "playwright/test";

import { fixturePhoto, test } from "./photos-fixture.ts";

// Either refusal means the caller is no longer the Photos owner: the open
// photo goes away and nothing more is asked of the library.
export const ownerAccessLost = (width: number) => {
  for (const status of [401, 403]) {
    test(`losing owner access (${status}) clears the open photo and stops library requests at ${width}`, async ({
      library,
      page,
    }, info) => {
      await page.setViewportSize({ height: 900, width });
      await page.clock.install();
      let owner = true;
      let statusCalls = 0;
      let deniedRequests = 0;
      await page.route("**/api/photos/immich/**", (route) => {
        if (route.request().url().endsWith("/status")) {
          statusCalls += 1;
          return owner ? route.fallback() : route.fulfill({ status });
        }
        if (!owner) {
          deniedRequests += 1;
        }
        return route.fallback();
      });
      await page.goto(`${library.url}/photos`);
      await page.locator(fixturePhoto(2)).click();
      const viewer = page.getByRole("dialog");
      await expect(viewer).toHaveAccessibleName("garden-lunch-2.jpg");
      // The photo finishes loading first, so no request of its own is still
      // in flight when access goes away.
      await expect
        .poll(() =>
          viewer
            .locator(".photos-media")
            .evaluate((image: HTMLImageElement) => image.naturalWidth)
        )
        .toBeGreaterThan(0);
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
      await page.screenshot({
        path: info.outputPath("photos-owner-denied.png"),
      });
    });
  }
};
