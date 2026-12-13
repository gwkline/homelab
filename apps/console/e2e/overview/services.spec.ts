import { chmodSync, mkdirSync } from "node:fs";

import { AxeBuilder as PlaywrightAxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const evidence = "/data/recovery/console-plan-v1/589-networking";

test("service inventory is namespace-aware, searchable, sortable and scoped to observed pods", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/services`);
  await expect(page.getByRole("heading", { name: "Services" })).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await expect(page.getByRole("table", { name: "Services" })).toBeVisible();
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("10.96.0.20");
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("80/TCP → 8080");

  await page.getByRole("button", { name: "Sort by namespace" }).focus();
  await expect(
    page.getByRole("button", { name: "Sort by namespace" })
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=namespace/u);
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("agents");
  await expect(page).toHaveURL(/namespace=agents/u);
  await page.getByRole("textbox", { name: "Search services" }).fill("headless");
  await expect(page).toHaveURL(/filter=headless/u);
  await expect(
    page.getByRole("row", { name: /panel-headless/u })
  ).toBeVisible();
  await expect(page.getByRole("row", { name: /external-alias/u })).toHaveCount(
    0
  );

  await page.goto(`${console.url}/services/agents/panel`);
  await expect(page.getByRole("heading", { name: "panel" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Selector-matched pods" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "agents/panel" })
  ).toHaveAttribute("href", "/pods/agents/panel");
  await expect(
    page.getByText(/not endpoint or reachability evidence/u)
  ).toBeVisible();

  await page.goto(`${console.url}/services/agents/panel-headless`);
  await expect(page.getByText("Headless · no cluster IP")).toBeVisible();
  await expect(
    page.getByText(
      "No observed pods match this selector in the service namespace."
    )
  ).toBeVisible();
  await expect(page.getByText("No ports declared")).toBeVisible();

  await page.goto(`${console.url}/services/sandbox/external-alias`);
  await expect(page.getByText("fixture.internal")).toBeVisible();
  await expect(
    page.getByText("No selector is declared, so pod matches are not evaluated.")
  ).toBeVisible();
});

test("service collection has no horizontal page overflow and passes axe in both themes", async ({
  console,
  page,
}) => {
  mkdirSync(evidence, { mode: 0o700, recursive: true });
  chmodSync(evidence, 0o700);
  // oxlint-disable no-await-in-loop -- viewport and theme changes must render sequential screenshots.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/services`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(page.getByRole("table", { name: "Services" })).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      await page.screenshot({
        fullPage: true,
        path: `${evidence}/services-${theme}-${width}.png`,
      });
      const accessibility = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});

test("service denial stays distinct from empty and reports pod source status", async ({
  servicesDeniedConsole,
  page,
}) => {
  await page.goto(`${servicesDeniedConsole.url}/services`);
  await expect(page.getByRole("heading", { name: "Services" })).toBeVisible();
  await expect(
    page.getByText(
      /Service access denied; check the console-reader Service list\/watch grant/u
    )
  ).toBeVisible();
  await expect(page.getByText(/Pod selector data live/u)).toBeVisible();
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
  mkdirSync(evidence, { mode: 0o700, recursive: true });
  chmodSync(evidence, 0o700);
  // oxlint-disable no-await-in-loop -- theme and viewport changes must render sequential screenshots.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${servicesDeniedConsole.url}/services`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(
        page.getByText(/Service access denied; check the console-reader/u)
      ).toBeVisible();
      await page.screenshot({
        fullPage: true,
        path: `${evidence}/services-denied-${theme}-${width}.png`,
      });
      const accessibility = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});
