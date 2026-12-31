import { expect } from "playwright/test";
import type { Page, TestInfo } from "playwright/test";

import { scrollMetrics } from "./photos-fling.ts";
import {
  focalWheel,
  pinchTimeline,
  wheelAndVirtualFocus,
  zoomOnMonth,
} from "./photos-interactions.ts";
import { returnToCachedMonth, scaleArchive } from "./photos-scale.ts";

export const exerciseScaleArchive = async (
  page: Page,
  url: string,
  width: number,
  info: TestInfo
) => {
  info.setTimeout(90_000);
  await page.setViewportSize({ height: 900, width });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const requested = await scaleArchive(page);
  await page.goto(`${url}/photos`);
  if (width === 1440) {
    await page.getByRole("button", { exact: true, name: "Panel" }).click();
  }
  await expect(page.getByText("100,800 items")).toBeVisible();
  const timeline = page.getByRole("region", {
    name: "Photo archive timeline",
  });
  const tiles = timeline.locator(".photos-tile");
  await expect(tiles.first()).toBeVisible();
  await wheelAndVirtualFocus(page, timeline);
  await focalWheel(page, timeline);
  await page.keyboard.press("-");
  await expect(timeline).toHaveAttribute("data-zoom", "days");
  if (width === 390) {
    await pinchTimeline(page, timeline);
    await page.keyboard.press("0");
  }
  await page.getByRole("button", { exact: true, name: "Years" }).click();
  await expect(timeline).toHaveAttribute("data-zoom", "years");
  await expect(
    timeline.getByRole("button", { name: /2026.*10,080 items/u })
  ).toBeVisible();
  await expect(
    timeline.locator('[data-month="2026"] .photos-period-covers img').first()
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("archive-years.png") });
  await timeline.getByRole("button", { name: /2026.*10,080 items/u }).click();
  await expect(timeline).toHaveAttribute("data-zoom", "months");
  await expect(
    timeline
      .locator('[data-month="2026-12-01"] .photos-period-covers img')
      .first()
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("archive-months.png") });
  const date = page.getByRole("slider", { name: "Jump to date" });
  await date.press("ArrowRight");
  await expect(date).toHaveAttribute("aria-valuetext", "November 2026");
  await date.press("ArrowLeft");
  await expect(date).toHaveAttribute("aria-valuetext", "December 2026");
  if (width === 1440) {
    await zoomOnMonth(page, timeline);
    await page.getByRole("button", { exact: true, name: "Months" }).click();
    await date.press("Home");
  }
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

  const zoom = (name: string) =>
    page.getByRole("button", { exact: true, name }).click();
  const picker = page.getByRole("combobox", { name: "Go to month or year" });
  await picker.selectOption("2021-06-01");
  await zoom("Months");
  await expect(date).toHaveAttribute("aria-valuetext", "June 2021");
  await zoom("Years");
  await zoom("Months");
  await expect(date).toHaveAttribute("aria-valuetext", "June 2021");
  await zoom("Days");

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
  await expect
    .poll(() =>
      timeline.evaluate((node) =>
        Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop)
      )
    )
    .toBeLessThanOrEqual(1);
  const jump = requested.slice(before);
  expect(jump).toContain("2017-01-01");
  expect(
    jump.every((month) => ["2017-01-01", "2017-02-01"].includes(month))
  ).toBe(true);
  await scrubber.hover();
  await page.screenshot({ path: info.outputPath("archive-timeline.png") });
  await scrollMetrics(page, timeline, width, 100_800);
  if (width === 1440) {
    await returnToCachedMonth(page, requested);
  }
  await scrubber.press("Home");
  await expect(scrubber).toHaveAttribute("aria-valuetext", "December 2026");
};
