import { expect } from "playwright/test";

import { test } from "./photos-fixture.ts";
import { focalWheel, roundTripAtPointer } from "./photos-interactions.ts";
import { scaleArchive } from "./photos-scale.ts";

export const archiveRegressions = (width: number) => {
  test(`keeps rows unshifted and preserves the month through pointer zoom at ${width}px`, async ({
    library,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await scaleArchive(page);
    await page.goto(`${library.url}/photos`);
    const timeline = page.getByRole("region", {
      name: "Photo archive timeline",
    });
    await roundTripAtPointer(page, timeline);
    await focalWheel(page, timeline);
  });

  test(`keeps the archive end selected when the viewport resizes at ${width}px`, async ({
    library,
    page,
  }) => {
    await page.setViewportSize({ height: 900, width });
    await scaleArchive(page);
    await page.goto(`${library.url}/photos`);
    const timeline = page.getByRole("region", {
      name: "Photo archive timeline",
    });
    const scrubber = page.getByRole("slider", { name: "Jump to date" });
    const bottomGap = () =>
      timeline.evaluate((node) =>
        Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)
      );
    await scrubber.press("End");
    await expect(
      timeline.locator('[data-month="2017-01-01"] .photos-tile').first()
    ).toBeAttached();
    await expect.poll(bottomGap).toBeLessThanOrEqual(1);
    await page.setViewportSize({ height: 1200, width });
    await expect.poll(bottomGap).toBeLessThanOrEqual(1);
    await page.setViewportSize({ height: 850, width });
    await expect.poll(bottomGap).toBeLessThanOrEqual(1);
    await expect(scrubber).toHaveAttribute("aria-valuetext", "January 2017");
    await scrubber.press("PageUp");
    await expect(scrubber).toHaveAttribute("aria-valuetext", "January 2018");
    await scrubber.press("PageDown");
    await expect(scrubber).toHaveAttribute("aria-valuetext", "January 2017");
    await scrubber.press("End");
    await expect.poll(bottomGap).toBeLessThanOrEqual(1);
    await timeline.evaluate((node) => node.scrollBy(0, -300));
    await expect.poll(bottomGap).toBeGreaterThan(200);
  });

  for (const delay of [0, 60]) {
    test(`lands at the hydrated archive bottom at ${width}px with ${delay}ms delay`, async ({
      library,
      page,
    }) => {
      await page.setViewportSize({ height: 900, width });
      await scaleArchive(page, undefined, delay);
      await page.goto(`${library.url}/photos`);
      const timeline = page.getByRole("region", {
        name: "Photo archive timeline",
      });
      const scrubber = page.getByRole("slider", { name: "Jump to date" });
      await scrubber.press("End");
      await expect(
        timeline.locator('[data-month="2017-01-01"] .photos-tile').first()
      ).toBeAttached();
      await expect
        .poll(() =>
          timeline.evaluate((node) =>
            Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)
          )
        )
        .toBeLessThanOrEqual(1);
    });
  }

  test(`previews a date drag before release and scales during zoom at ${width}px`, async ({
    library,
    page,
  }, info) => {
    await page.setViewportSize({ height: 900, width });
    const requests = await scaleArchive(page);
    await page.goto(`${library.url}/photos`);
    const timeline = page.getByRole("region", {
      name: "Photo archive timeline",
    });
    const rail = page.getByRole("slider", { name: "Jump to date" });
    await expect(timeline.locator(".photos-tile").first()).toBeVisible();
    const bounds = await rail.boundingBox();
    expect(bounds).not.toBeNull();
    if (!bounds) {
      return;
    }
    const x = bounds.x + bounds.width / 2;
    await page.mouse.move(x, bounds.y + bounds.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(x, bounds.y + bounds.height * 0.55);
    await expect
      .poll(() => timeline.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(100_000);
    await expect(timeline.locator(".photos-loading-row").first()).toBeVisible();
    expect(requests).toEqual(["2026-12-01"]);
    await page.mouse.up();
    await expect(timeline.locator(".photos-tile").first()).toBeVisible();
    const grid = await timeline.boundingBox();
    expect(grid).not.toBeNull();
    if (!grid) {
      return;
    }
    await timeline.focus();
    await page.mouse.move(grid.x + grid.width / 2, grid.y + grid.height / 2);
    const before = await timeline
      .locator(".photos-justified-row")
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().height)
      );
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -45);
    const sheet = timeline.locator(".photos-archive-sheet");
    await expect(timeline).not.toHaveAttribute("data-zoom-offset", "0");
    await expect(timeline).toHaveAttribute("data-zoom", "days");
    await expect(sheet).toHaveCSS("transform", "none");
    const geometry = await timeline
      .locator(".photos-justified-row")
      .evaluateAll((rows) =>
        rows.map((row) => {
          const rowBounds = row.getBoundingClientRect();
          return {
            contained: [...row.children].every((tile) => {
              const rect = tile.getBoundingClientRect();
              return (
                rect.left >= rowBounds.left - 1 &&
                rect.right <= rowBounds.right + 1
              );
            }),
            height: rowBounds.height,
          };
        })
      );
    expect(geometry.every(({ contained }) => contained)).toBe(true);
    expect(geometry.map(({ height }) => height)).not.toEqual(before);
    await page.screenshot({
      path: info.outputPath("archive-mid-zoom.png"),
      timeout: 5000,
    });
    await page.keyboard.up("Control");
    await expect(timeline).toHaveAttribute("data-zoom-offset", "0");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -45);
    await page.keyboard.up("Control");
    await expect(timeline).toHaveAttribute("data-zoom-offset", "0");
  });
};
