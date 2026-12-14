import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Knowledge search is explicit, cited, keyboard usable, and keeps query out of URLs", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { name: "Knowledge" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/knowledge$/u);
  await expect(
    page.getByRole("heading", { name: "Knowledge search" })
  ).toBeVisible();
  const query = page.getByRole("searchbox", {
    name: "Search indexed knowledge",
  });
  await query.fill("synthetic query text");
  await page.keyboard.press("Enter");
  await expect(page.locator(".knowledge-result")).toHaveCount(2);
  await expect(page.locator(".knowledge-result").first()).toContainText(
    "Knowledge search integration"
  );
  await expect(
    page.getByRole("link", { name: "Open cited source" })
  ).toHaveAttribute(
    "href",
    "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md"
  );
  await expect(page).toHaveURL(`${console.url}/knowledge`);
  await page.reload();
  await expect(query).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "synthetic query text"
  );
});

test("Knowledge search shows denied and unconfigured responses without result content", async ({
  knowledgeDeniedConsole,
  knowledgeUnconfiguredConsole,
  page,
}) => {
  await page.goto(`${knowledgeDeniedConsole.url}/knowledge`);
  await page
    .getByRole("searchbox", { name: "Search indexed knowledge" })
    .fill("synthetic denied query");
  await page.getByRole("button", { exact: true, name: "Search" }).click();
  await expect(page.getByRole("alert")).toContainText("access was denied");
  await expect(page.locator(".knowledge-result")).toHaveCount(0);

  await page.goto(`${knowledgeUnconfiguredConsole.url}/knowledge`);
  await page
    .getByRole("searchbox", { name: "Search indexed knowledge" })
    .fill("synthetic unconfigured query");
  await page.getByRole("button", { exact: true, name: "Search" }).click();
  await expect(page.getByRole("status")).toContainText("not configured");
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
});

test("Knowledge search has no overflow and passes axe across themes and widths", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each theme and viewport needs a stable screenshot.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/knowledge`);
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(
        page.getByRole("heading", { name: "Knowledge search" })
      ).toBeVisible();
      const size = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(size.body).toBeLessThanOrEqual(size.viewport);
      const screenshot = testInfo.outputPath(`knowledge-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});
