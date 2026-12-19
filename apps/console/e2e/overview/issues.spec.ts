import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Pod issues navigation, route filters, reload and Pod detail links", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page
    .getByRole("navigation", { name: "Console" })
    .getByRole("link", { name: "Issues" })
    .click();
  await expect(page).toHaveURL(/\/issues$/u);
  await expect(page.getByRole("heading", { name: "Issues" })).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await expect(page.getByText(/current issue/u)).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "crashy" })
  ).toHaveAttribute("href", "/pods/sandbox/crashy");
  const crashyRow = page.locator(".issues-row").filter({ hasText: "crashy" });
  await expect(crashyRow.getByText("Container restarting")).toBeVisible();
  await expect(crashyRow.getByText("4 restarts observed")).toBeVisible();
  await expect(
    crashyRow.getByRole("link", { exact: true, name: "crashy" })
  ).toHaveCount(1);
  await expect(
    crashyRow.getByRole("link", { name: "Show activity for sandbox/crashy" })
  ).toBeVisible();
  await expect(crashyRow.getByText("CrashLoopBackOff")).not.toBeVisible();
  await page.getByText("About issue signals", { exact: true }).click();
  await expect(
    page.getByText(/Restart counts alone do not mean/u)
  ).toBeVisible();
  await page.getByText("About issue signals", { exact: true }).click();

  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await page
    .getByRole("combobox", { name: "Issue filter" })
    .selectOption("unhealthy");
  await page.getByRole("textbox", { name: "Search pod issues" }).fill("crashy");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(page).toHaveURL(/status=unhealthy/u);
  await expect(page).toHaveURL(/filter=crashy/u);
  await expect(
    page
      .locator(".issues-row")
      .getByRole("link", { exact: true, name: "crashy" })
  ).toBeVisible();
  await expect(
    page.locator(".issues-row").getByText("Container restarting")
  ).toHaveCount(1);
  await expect(
    page.locator(".issues-row a[href='/pods/sandbox/crashy']")
  ).toHaveCount(1);
  await page.reload();
  await expect(
    page
      .locator(".issues-row")
      .getByRole("link", { exact: true, name: "crashy" })
  ).toBeVisible();
  await page
    .locator(".issues-row")
    .getByRole("link", { exact: true, name: "crashy" })
    .click();
  await expect(page).toHaveURL(/\/pods\/sandbox\/crashy$/u);
  await expect(page.getByRole("heading", { name: "crashy" })).toBeVisible();
});

test("Pod issues reports denied access and offers a retry", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(
    `${deniedConsole.url}/issues?namespace=sandbox&status=unhealthy`
  );
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
  await page.getByRole("link", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
});

test("Pod issues stays usable at mobile widths in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each screenshot needs a stable viewport and theme in the shared page.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/issues`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await toggle.click();
      }
      await expect(page.getByRole("heading", { name: "Issues" })).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      if (width === 390 || width === 1280) {
        const screenshot = testInfo.outputPath(
          `pod-issues-${theme}-${width}.png`
        );
        mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
        await page.screenshot({ fullPage: true, path: screenshot });
        chmodSync(screenshot, 0o600);
        const accessibility = await new AxeBuilder({ page }).analyze();
        expect(accessibility.violations).toEqual([]);
      }
    }
  }
});
