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

for (const width of [320, 390, 1280]) {
  test(`Page layouts preserve context and inspector focus at ${width}px`, async ({
    console,
    page,
  }, testInfo) => {
    await page.setViewportSize({ height: 900, width });
    await page.goto(`${console.url}/gallery`);
    if (width >= 1280) {
      await page.getByRole("button", { exact: true, name: "Panel" }).click();
    }
    const layouts = page.getByRole("region", { name: "Page layouts" });
    await expect(layouts.locator(".page-layout")).toHaveCount(5);
    expect(
      await page
        .locator("#main")
        .evaluate((main) => main.scrollWidth <= main.clientWidth)
    ).toBe(true);
    await expect(page.locator("#main h1")).toHaveCount(1);
    await expect(layouts.getByRole("heading", { level: 3 })).toHaveCount(5);
    const search = layouts.getByLabel("Search example apps", { exact: true });
    await search.fill("missing");
    await expect(layouts.getByText("No matching apps")).toBeVisible();
    await search.fill("knowledge");
    await expect(
      layouts.locator(".status", { hasText: "Scaled to zero" })
    ).toBeVisible();
    await search.fill("");
    const trigger = layouts.getByRole("button", {
      name: "knowledge-embedder-7c8d9e0f2",
    });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const inspector = layouts.getByRole("region", {
      name: "knowledge-embedder-7c8d9e0f2",
    });
    await expect(inspector).toBeFocused();
    await expect(trigger).toBeVisible({ visible: width >= 1280 });
    expect(
      await layouts.evaluate((node) => node.scrollWidth <= node.clientWidth)
    ).toBe(true);
    await page.setViewportSize({ height: 1800, width });
    await layouts.screenshot({ path: testInfo.outputPath("layouts.png") });
    await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await inspector.focus();
    await layouts.screenshot({ path: testInfo.outputPath("layouts-dark.png") });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await inspector.getByRole("button", { name: "Back to list" }).click();
    await expect(trigger).toBeFocused();
  });
}
