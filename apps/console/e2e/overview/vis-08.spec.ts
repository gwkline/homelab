import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("VIS-08 every Gallery status and freshness state has readable text and is axe-clean", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  const status = page.locator('section[aria-label="Status"]');
  await expect(status.locator("[data-gallery-kind]")).toHaveCount(5);
  // oxlint-disable no-await-in-loop -- every gallery state is inspected in the same DOM.
  for (const label of ["ok", "warn", "danger", "info", "neutral"]) {
    await expect(
      status.locator(`[data-gallery-kind="${label}"]`)
    ).toContainText(label);
  }
  const freshness = page.locator('section[aria-label="Freshness"]');
  for (const label of ["Live", "Reconnecting", "Stale", "Denied", "No data"]) {
    await expect(
      freshness.getByText(new RegExp(label, "iu")).first()
    ).toBeVisible();
  }
  for (const theme of ["light", "dark"] as const) {
    await page.locator(".shell").evaluate((shell, value) => {
      shell.dataset.theme = value;
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const section of [status, freshness]) {
      const result = await new AxeBuilder({ page })
        .include(
          `section[aria-label="${await section.getAttribute("aria-label")}"]`
        )
        .analyze();
      expect(
        result.violations,
        `${theme} ${await section.getAttribute("aria-label")}`
      ).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});
