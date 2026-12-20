import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("a mounted Overview chart advances when the next real fixture sample arrives", async ({
  console,
  page,
}, testInfo) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const chart = page.locator("svg.sparkline[data-sparkline-state=ok]").first();
  await expect(chart).toBeVisible();
  await chart.focus();
  const caption = page.locator(".history-caption").first();
  await expect(caption).toContainText("Last sample");
  const firstCaption = (await caption.textContent()) ?? "";
  const firstPath = await chart.locator("path").getAttribute("d");
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const startedAt = performance.now();
  await expect
    .poll(() => chart.locator("path").getAttribute("d"), {
      intervals: [250, 500, 1000],
      timeout: 60_000,
    })
    .not.toBe(firstPath);
  await expect(caption).not.toHaveText(firstCaption);
  const elapsedMs = performance.now() - startedAt;
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  expect(
    await chart.evaluate((element) => document.activeElement === element)
  ).toBe(true);
  testInfo.annotations.push({
    description: String(elapsedMs),
    type: "mounted-chart-refresh-latency-ms",
  });
});
