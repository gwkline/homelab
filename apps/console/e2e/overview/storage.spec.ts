import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import type { Page, TestInfo } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Closing history finds the growth tile after its machine changes", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/storage?map=growth&range=6h&namespace=agents&claim=console-data&node=agent-1`
  );
  const tile = page
    .getByRole("region", { name: "Space by app volume" })
    .getByRole("link", { name: /console-data/u });
  await expect(
    page.getByRole("status").filter({
      hasText: /Change in space used over 6h|Some changes are unavailable/u,
    })
  ).toBeVisible();
  await page.getByRole("button", { name: "Close detail" }).click();
  await expect(tile).toHaveAttribute("href", /node=server/u);
  await expect(tile).toBeFocused();
});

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
  await page.getByRole("button", { name: /Search.*(?:Ctrl K|⌘ K)/u }).focus();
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
    page.getByText(/Several can share one physical disk/u)
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { exact: true, name: "server" })
      .getByRole("heading", { name: "server" })
  ).toBeVisible();
  const machine = page.getByRole("region", { exact: true, name: "server" });
  await expect(
    machine.getByRole("progressbar", { name: /^server:/u })
  ).toBeVisible();
  await expect(machine.getByText(/GiB free/u)).toBeVisible();
  await expect(
    page.getByText("Host storage isn't connected", { exact: true })
  ).toBeVisible();
  await page.getByText("Host storage isn't connected", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Host storage details" })
  ).toBeVisible();
  await expect(
    page.getByText(/Unconfigured · no host paths scanned/u)
  ).toBeVisible();
  await page.getByText("Scope and limits", { exact: true }).click();
  await expect(
    page.getByText(/Physical SSD identity is unsupported/u)
  ).toBeVisible();
  const table = page.getByRole("table", {
    name: /^Application volumes on /u,
  });
  await expect(
    machine.getByRole("columnheader", { exact: true, name: "Free" })
  ).toBeVisible();
  await expect(
    machine.getByRole("columnheader", { exact: true, name: "Machine" })
  ).toHaveCount(0);
  await expect(
    table.getByRole("link", { name: "agents/console-data" })
  ).toBeVisible();
  await expect(
    table.getByRole("link", { name: "database/pg-primary" })
  ).toBeVisible();
  await page.getByLabel("Sort volumes by").selectOption("utilization");
  await expect(
    page.getByRole("button", { name: "Descending ↓" })
  ).toBeVisible();
  await page.getByLabel("Sort volumes by").selectOption("growth");
  await expect(page).toHaveURL(/sort=growth/u);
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
  await expect(page.getByText("No volumes match these filters.")).toBeVisible();
  await expect(page).toHaveURL(/filter=not-a-claim/u);
  await page.getByRole("textbox", { name: "Filter volumes" }).fill("");
  await page.getByText("Filters", { exact: true }).click();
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
    page.getByRole("img", { name: /Volume usage in bytes over 6h/u })
  ).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/namespace=database.*claim=pg-primary/u);
  await expect(
    page.getByRole("img", { name: /Volume usage in bytes over 6h/u })
  ).toBeVisible();

  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expectAccessible(page);
  await saveShot(page, testInfo, "storage-desktop-dark.png");
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.locator(".storage-mobile").first()).toBeVisible();
  await expect(
    page.locator(".storage-machine .storage-table-wrap").first()
  ).toBeHidden();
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

test("local disk fixture has scoped drilldown and accessible history", async ({
  localDiskConsole,
  page,
}, testInfo) => {
  const fixture = await localDiskConsole();
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${fixture.url}/storage?range=7d`);
  await page
    .getByText("Some host storage readings incomplete", { exact: true })
    .click();
  const panel = page.getByRole("region", {
    name: "Directory and worktree size history",
  });
  await expect(panel).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "Fixture filesystem space used" })
  ).toHaveAttribute("value", "99");
  await expect(
    panel.getByText(/Unknown · incomplete observation/u)
  ).toBeVisible();
  await expect(
    page.getByText(/Some filesystem or directory observations are incomplete/u)
  ).toBeVisible();
  await page.getByText("Scope and limits", { exact: true }).click();
  await expect(
    page.getByText(/Physical SSD identity is unsupported/u)
  ).toBeVisible();
  await expect(panel.getByText(/\+2\.0 GiB/u)).toBeVisible();
  await panel.getByRole("button", { name: "Sort by name" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    panel.getByRole("button", { name: "Sort by name" })
  ).toHaveAttribute("aria-pressed", "true");
  const worktree = panel.getByRole("link", {
    name: "worktree · Console checkout fixture",
  });
  await worktree.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/disk=fixture-worktree/u);
  await expect(
    page.getByRole("heading", { name: "worktree · Console checkout fixture" })
  ).toBeVisible();
  const localChart = page.locator(".storage-detail .ts-frame");
  await expect(localChart).toBeVisible();
  await localChart.focus();
  await localChart.press("ArrowRight");
  await expect(page.locator(".storage-detail .chart-readout")).toContainText(
    "Console checkout fixture"
  );
  await expect(page.locator(".storage-detail .chart-readout")).toContainText(
    "Dec"
  );
  await page.evaluate(() => {
    document.querySelector(".main")?.scrollTo(0, 0);
  });
  const target = testInfo.outputPath("local-disk-fixture-wide-light.png");
  mkdirSync(path.dirname(target), { mode: 0o700, recursive: true });
  chmodSync(path.dirname(target), 0o700);
  await page.screenshot({ fullPage: true, path: target });
  chmodSync(target, 0o600);
  await expectAccessible(page);

  await page.getByRole("button", { name: /dark theme/iu }).click();
  await expect(page.locator(".shell")).toHaveAttribute("data-theme", "dark");
  const wideDark = testInfo.outputPath("local-disk-fixture-wide-dark.png");
  await page.screenshot({ fullPage: true, path: wideDark });
  chmodSync(wideDark, 0o600);
  await expectAccessible(page);
  await page.setViewportSize({ height: 900, width: 390 });
  await expect(worktree).toBeVisible();
  const narrow = testInfo.outputPath("local-disk-fixture-narrow-dark.png");
  await page.screenshot({ fullPage: true, path: narrow });
  chmodSync(narrow, 0o600);
  await expectAccessible(page);
  await page.getByRole("button", { name: /light theme/iu }).click();
  const narrowLight = testInfo.outputPath(
    "local-disk-fixture-narrow-light.png"
  );
  await page.screenshot({ fullPage: true, path: narrowLight });
  chmodSync(narrowLight, 0o600);
  await expectAccessible(page);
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
