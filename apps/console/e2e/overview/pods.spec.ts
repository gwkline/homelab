import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder as PlaywrightAxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("pod collection navigation, namespaced identity, filters, sort and reload", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { name: "Pods" }).click();
  await page.getByRole("button", { exact: true, name: "Panel" }).click();
  await expect(page).not.toHaveURL(/filter=|namespace=/u);
  await expect(page.getByRole("heading", { name: "Pods" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Pods" })).toBeVisible();
  await expect(page.getByRole("row", { name: /crashy/u })).toContainText(
    "Keeps restarting after exiting"
  );
  await expect(page.getByRole("row", { name: /crashy/u })).toContainText(
    "0/1 ready"
  );
  await expect(
    page.getByRole("row", { name: /nightly-run-42-pod/u })
  ).toContainText("Completed");
  await expect(
    page.locator('a[href="/machines/agent-2"]').first()
  ).toBeVisible();
  await expect(page.getByRole("row", { name: /panel/u })).toHaveCount(2);
  await expect(
    page.getByRole("row", { name: /panel.*sandbox/u })
  ).toContainText("Unscheduled");
  await expect(
    page.getByRole("row", { name: /panel.*sandbox/u })
  ).toContainText("Waiting for a machine");
  await page.getByText("Filter", { exact: true }).click();
  await page.getByRole("button", { name: "Sort by restarts" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=restarts/u);
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await page.getByRole("textbox", { name: "Search pods" }).fill("builder");
  await expect(page).toHaveURL(/filter=builder/u);
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(
    page.getByRole("button", { name: "Edit filter Search builder" })
  ).toHaveText("builder");
  await expect(
    page.getByRole("button", { name: "Edit filter Namespace sandbox" })
  ).toHaveText("sandbox");
  await expect(page.getByRole("row", { name: /builder-7/u })).toBeVisible();
  await expect(page.getByRole("row", { name: /panel/u })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { exact: true, name: "Panel" }).click();
  await expect(page.getByRole("row", { name: /builder-7/u })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/filter=|namespace=/u);
  await expect(page.locator(".collection-toolbar-active")).toHaveCount(0);
  await page.getByRole("button", { exact: true, name: "Sort by name" }).focus();
  await expect(
    page.getByRole("button", { exact: true, name: "Sort by name" })
  ).toBeFocused();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("combobox", { name: "Search commands" });
  await palette.fill("Pods");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pods/u);
});

test("pod collection is readable at mobile and narrow widths in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each screenshot needs a stable viewport and theme in the shared page.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/pods`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await toggle.click();
      }
      await expect(page.getByRole("table", { name: "Pods" })).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      if (width === 390 || width === 1280) {
        const screenshot = testInfo.outputPath(`pods-${theme}-${width}.png`);
        mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
        await page.screenshot({
          fullPage: true,
          path: screenshot,
        });
        chmodSync(screenshot, 0o600);
        const accessibility = await new PlaywrightAxeBuilder({
          page,
        }).analyze();
        expect(accessibility.violations).toEqual([]);
      }
    }
  }
});

test("scoped empty results retain scope and filters; an initial denial offers retry", async ({
  console,
  deniedConsole,
  page,
}) => {
  await page.goto(`${console.url}/pods?namespace=not-observed`);
  await expect(
    page.getByText(/Namespace not-observed · 0 of \d+ pods/u)
  ).toBeVisible();
  await expect(
    page.getByText("No pods match the current search and scope.")
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Search pods" })
  ).toBeVisible();
  await page.goto(`${deniedConsole.url}/pods`);
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
  await page.getByRole("link", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
});

test("pod pagination retains namespace and filter through navigation and reload", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/pods?namespace=sandbox&filter=pending-`);
  await expect(page.getByRole("row", { name: /pending-00/u })).toBeVisible();
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(page).toHaveURL(/filter=pending-/u);
  await expect(page).toHaveURL(/page=2/u);
  await expect(page.getByRole("row", { name: /pending-25/u })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("row", { name: /pending-25/u })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(page).toHaveURL(/filter=pending-/u);
  await expect(page.getByRole("row", { name: /pending-00/u })).toBeVisible();
});

test("pod breadcrumb restores filtered page after refresh", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/pods?namespace=sandbox&filter=pending-&page=2&sort=name`
  );
  await page.getByRole("link", { name: "pending-25" }).click();
  await page.reload();
  await page.getByRole("link", { name: "Pods · sandbox" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(page.getByRole("link", { name: "pending-25" })).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    filter: "pending-",
    namespace: "sandbox",
    page: "2",
    sort: "name",
  });
});
