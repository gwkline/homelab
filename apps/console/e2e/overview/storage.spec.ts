import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import type { Page, TestInfo } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const saveShot = async (page: Page, testInfo: TestInfo, name: string) => {
  const target = testInfo.outputPath(name);
  const directory = path.dirname(target);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  chmodSync(directory, 0o700);
  await page.screenshot({ fullPage: true, path: target });
  chmodSync(target, 0o600);
};

const expectAccessible = async (page: Page) => {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
};

test("Storage navigation, URL state, responsive views, themes and accessibility", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 1000, width: 1280 });
  await page.goto(`${console.url}/`);
  await page.getByRole("button", { name: "Search ⌘/Ctrl K" }).focus();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.locator("input").fill("Storage");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/storage/u);
  await expect(
    page.getByRole("heading", { exact: true, name: "Storage" })
  ).toBeVisible();
  await expect(
    page.getByText(
      /Filesystem pressure observed through kubelet volume statistics/u
    )
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Filesystem and directory usage" })
  ).toBeVisible();
  await expect(
    page.getByText(/Physical SSD attribution is unsupported/u)
  ).toBeVisible();
  await expect(
    page.getByText(/Unconfigured · no host paths scanned/u)
  ).toBeVisible();
  const table = page.getByRole("table", {
    name: "Observed kubelet filesystem series",
  });
  await expect(
    table.getByRole("link", { name: "agents/console-data" })
  ).toBeVisible();
  await expect(
    table.getByRole("link", { name: "database/pg-primary" })
  ).toBeVisible();
  await saveShot(page, testInfo, "storage-desktop-light.png");
  await expectAccessible(page);

  await page.getByRole("textbox", { name: "Filter volumes" }).fill("database");
  await expect(page).toHaveURL(/filter=database/u);
  await expect(
    table.getByRole("link", { name: "database/pg-primary" })
  ).toBeVisible();
  await expect(
    table.getByRole("link", { name: "agents/console-data" })
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Filter volumes" })
    .fill("not-a-claim");
  await expect(
    page.getByText("No observed claims match this filter.")
  ).toBeVisible();
  await expect(page).toHaveURL(/filter=not-a-claim/u);
  await page.getByRole("textbox", { name: "Filter volumes" }).fill("");
  await page.getByLabel("Node scope").selectOption("agent-1");
  await expect(page).toHaveURL(/node=agent-1/u);
  await expect(
    table.getByRole("link", { name: "agents/cache-data" })
  ).toBeVisible();
  await expect(
    table.getByRole("link", { name: "agents/console-data" })
  ).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Node scope")).toHaveValue("agent-1");

  await page.goto(
    `${console.url}/storage?namespace=database&claim=pg-primary&sort=utilization&dir=desc&range=6h`
  );
  await expect(page.getByLabel("Comparison period")).toHaveValue("6h");
  await expect(
    page.getByRole("heading", { name: "database/pg-primary" })
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: /Kubelet-reported used bytes over 6h/u })
  ).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/namespace=database.*claim=pg-primary/u);
  await expect(
    page.getByRole("img", { name: /Kubelet-reported used bytes over 6h/u })
  ).toBeVisible();

  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expectAccessible(page);
  await saveShot(page, testInfo, "storage-desktop-dark.png");
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.locator(".storage-mobile")).toBeVisible();
  await expect(page.locator(".storage-table-wrap")).toBeHidden();
  await expectAccessible(page);
  await saveShot(page, testInfo, "storage-mobile-dark.png");

  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expectAccessible(page);
  await saveShot(page, testInfo, "storage-mobile-light.png");
  await page.setViewportSize({ height: 720, width: 320 });
  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(noHorizontalOverflow).toBe(true);
});

test("Storage distinguishes empty, partial, denied, failed and unavailable metrics", async ({
  page,
  storageConsole,
}) => {
  const cases = [
    {
      expected: "Metrics answered, but no observed volume series",
      state: "empty",
    },
    {
      expected: "Some volume readings are missing or failed",
      state: "partial",
    },
    { expected: "Metrics access denied", state: "denied" },
    { expected: "Metrics response failed validation", state: "failed" },
    { expected: "Metrics service unavailable", state: "unavailable" },
  ] as const;
  // Keep these isolated fixture runs sequential.
  // oxlint-disable no-await-in-loop
  for (const entry of cases) {
    const fixture = await storageConsole(entry.state);
    await page.goto(`${fixture.url}/storage`);
    await expect(
      page.locator(".storage-status-block .storage-freshness")
    ).toContainText(entry.expected);
  }
});
