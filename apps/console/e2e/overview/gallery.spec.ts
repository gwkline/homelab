import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Gallery page scroll region is keyboard reachable and scrolls", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 800, width: 320 });
  await page.goto(`${console.url}/gallery`);
  const overflowingIndex = await page
    .locator(".table-viewport.data-table-narrow-table")
    .evaluateAll((elements) =>
      elements.findIndex((element) => element.scrollWidth > element.clientWidth)
    );
  expect(
    overflowingIndex,
    "Gallery has an actually overflowing table"
  ).toBeGreaterThanOrEqual(0);
  const tableScroll = page
    .locator(".table-viewport.data-table-narrow-table")
    .nth(overflowingIndex);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  // oxlint-disable no-await-in-loop -- Tab order must be exercised sequentially.
  for (let tab = 0; tab < 200; tab += 1) {
    if (
      await tableScroll.evaluate(
        (element) => element === document.activeElement
      )
    ) {
      break;
    }
    await page.keyboard.press("Tab");
  }
  // oxlint-enable no-await-in-loop
  await expect(tableScroll).toBeFocused();
  const start = await tableScroll.evaluate((element) => element.scrollLeft);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => tableScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(start);
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() => tableScroll.evaluate((element) => element.scrollLeft))
    .toBe(0);
});
