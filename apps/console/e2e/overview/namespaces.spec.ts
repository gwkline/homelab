import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("namespace inventory filters, sorts, reloads, and opens scoped detail links", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/namespaces?filter=agents&sort=phase&dir=desc`
  );
  await expect(page.getByRole("heading", { name: "Namespaces" })).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Search namespaces" })
  ).toHaveValue("agents");
  await expect(
    page.getByRole("link", { exact: true, name: "agents" })
  ).toHaveAttribute("href", "/namespaces/agents");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Search namespaces" })
  ).toHaveValue("agents");
  await page.getByRole("button", { name: "Name" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=name/u);
  await page.getByRole("link", { exact: true, name: "agents" }).click();
  await expect(page).toHaveURL(/\/namespaces\/agents$/u);
  await expect(page.getByText(/Active · created/u)).toBeVisible();
  await expect(page.getByRole("link", { name: "Browse pods" })).toHaveAttribute(
    "href",
    "/pods?namespace=agents"
  );
  await expect(
    page.getByRole("link", { name: "Browse services" })
  ).toHaveAttribute("href", "/services?namespace=agents");
  await page.goto(`${console.url}/namespaces/not-seen`);
  await expect(
    page.getByText("Namespace not-seen was not found in the current inventory.")
  ).toBeVisible();
});

test("namespace inventory and direct detail navigation appear in Console", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/pods`);
  await page.getByRole("link", { name: "Namespaces" }).click();
  await expect(page).toHaveURL(/\/namespaces$/u);
  await expect(page.getByRole("row", { name: /kube-system/u })).toBeVisible();
  await expect(page.getByRole("row", { name: /empty-fixture/u })).toBeVisible();
  await page.goto(`${console.url}/namespaces/sandbox`);
  await expect(page.getByRole("heading", { name: "sandbox" })).toBeVisible();
});

test("namespace watch denial is distinct from an empty inventory and retryable", async ({
  namespaceDeniedConsole,
  page,
}) => {
  await page.goto(`${namespaceDeniedConsole.url}/namespaces`);
  await expect(page.getByRole("alert")).toContainText(
    "Namespace access denied"
  );
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
});

test("a denied Pod feed does not erase namespaces or fabricate Pod counts", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(`${deniedConsole.url}/namespaces`);
  const row = page.getByRole("row", { name: /empty-fixture/u });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Unavailable");
  await expect(row).toContainText("0");
});

test("namespace list supports keyboard use and passes axe at narrow and wide sizes in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each viewport and theme must render serially in the shared browser.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/namespaces`);
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(
        page.getByRole("heading", { name: "Namespaces" })
      ).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(page.locator(":focus-visible")).toHaveCount(1);
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(width);
      const screenshot = testInfo.outputPath(
        `namespaces-${theme}-${width}.png`
      );
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
});
