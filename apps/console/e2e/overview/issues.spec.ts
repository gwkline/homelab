import { chmodSync, mkdirSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const evidence = "/data/recovery/console-plan-v1/console-events";

test("Pod issues navigation, route filters, reload and Pod detail links", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { name: "Pod issues" }).click();
  await expect(page).toHaveURL(/\/issues$/u);
  await expect(page.getByRole("heading", { name: "Pod issues" })).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await expect(page.getByText("Live pod stream")).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "crashy" })
  ).toHaveAttribute("href", "/pods/sandbox/crashy");
  const crashyCard = page.locator(".issues-card").filter({ hasText: "crashy" });
  await expect(
    crashyCard.getByText("Unhealthy", { exact: true })
  ).toBeVisible();
  await expect(crashyCard.getByText("Observed restarts: 4")).toBeVisible();
  await expect(page.getByText(/do not by themselves mean/u)).toBeVisible();

  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await page
    .getByRole("combobox", { name: "Issue filter" })
    .selectOption("restarts");
  await page.getByRole("textbox", { name: "Search pod issues" }).fill("crashy");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(page).toHaveURL(/status=restarts/u);
  await expect(page).toHaveURL(/filter=crashy/u);
  await expect(
    page.getByRole("link", { name: "Open sandbox/crashy details" })
  ).toBeVisible();
  await expect(
    page.locator(".issues-card").getByText("Unhealthy", { exact: true })
  ).toHaveCount(1);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Open sandbox/crashy details" })
  ).toBeVisible();
  await page.getByRole("link", { name: "Open sandbox/crashy details" }).click();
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
}) => {
  mkdirSync(evidence, { mode: 0o700, recursive: true });
  chmodSync(evidence, 0o700);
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
      await expect(
        page.getByRole("heading", { name: "Pod issues" })
      ).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      if (width === 390 || width === 1280) {
        const screenshot = `${evidence}/pod-issues-${theme}-${width}.png`;
        await page.screenshot({ fullPage: true, path: screenshot });
        chmodSync(screenshot, 0o600);
        const accessibility = await new AxeBuilder({ page }).analyze();
        expect(accessibility.violations).toEqual([]);
      }
    }
  }
});
