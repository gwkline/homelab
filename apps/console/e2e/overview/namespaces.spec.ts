import { chmodSync, mkdirSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const evidence = "/data/recovery/console-plan-v1/console-events/namespaces";

test("namespace rows are derived from observed pods and scoped routes restore through reload and Back", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/namespaces?filter=agents&sort=restarts&dir=desc&page=1`
  );
  await expect(
    page.getByText("Namespaces observed through the current pod stream", {
      exact: false,
    })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "agents" })
  ).toHaveAttribute("href", "/namespaces/agents");
  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Search namespaces" })
  ).toHaveValue("agents");
  await page.getByRole("button", { name: "Name" }).click();
  await expect(page).toHaveURL(/dir=asc.*sort=name/u);
  await page.getByRole("link", { exact: true, name: "agents" }).click();
  await page.goBack();
  await expect(page).toHaveURL(/dir=asc.*filter=agents.*sort=name/u);
  await page.getByRole("link", { exact: true, name: "agents" }).click();
  await expect(page).toHaveURL(/\/namespaces\/agents$/u);
  await expect(
    page.getByRole("link", { name: "Browse pods in agents" })
  ).toHaveAttribute("href", "/pods?namespace=agents");
  await page.goBack();
  await expect(page).toHaveURL(/dir=asc.*filter=agents.*sort=name/u);
  await expect(
    page.getByRole("searchbox", { name: "Search namespaces" })
  ).toHaveValue("agents");
});

test("namespace collection opens from Console navigation and direct detail routes load", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/pods`);
  await page.getByRole("link", { name: "Namespaces" }).click();
  await expect(page).toHaveURL(/\/namespaces$/u);
  await expect(page.getByRole("heading", { name: "Namespaces" })).toBeVisible();
  await page.goto(`${console.url}/namespaces/agents`);
  await expect(page.getByRole("heading", { name: "agents" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Browse pods in agents" })
  ).toHaveAttribute("href", "/pods?namespace=agents");
});

test("namespace views distinguish no observed pods and unavailable pod access", async ({
  console,
  deniedConsole,
  page,
}) => {
  await page.goto(`${console.url}/namespaces/not-seen`);
  await expect(
    page.getByText("No pods are currently observed in namespace not-seen")
  ).toBeVisible();
  await page.goto(`${deniedConsole.url}/namespaces`);
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
});

test("namespace list remains usable and accessible at narrow and wide widths in both themes", async ({
  console,
  page,
}) => {
  mkdirSync(evidence, { mode: 0o700, recursive: true });
  chmodSync(evidence, 0o700);
  // oxlint-disable no-await-in-loop -- screenshots and accessibility are checked serially by theme and viewport.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/namespaces`);
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(
        page.getByRole("heading", { name: "Namespaces" })
      ).toBeVisible();
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(width);
      if (width === 390 || width === 1280) {
        const screenshot = `${evidence}/namespaces-${theme}-${width}.png`;
        await page.screenshot({
          fullPage: true,
          path: screenshot,
        });
        chmodSync(screenshot, 0o600);
        const accessibility = await new AxeBuilder({ page }).analyze();
        expect(accessibility.violations).toEqual([]);
      }
    }
  }
});
