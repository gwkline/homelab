import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("the shell palette opens from its shortcut and restores focus on Escape", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const trigger = page.getByRole("button", { name: /Search/u });
  await trigger.click();
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Command palette" })
  ).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await expect(
    page.getByRole("status").filter({ hasText: /results?$/u })
  ).toBeVisible();
  await input.fill("nothing-matches-this");
  await expect(page.getByText("No commands match.")).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "0 results" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("machine detail commands use loaded machines and restore the URL after reload", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await input.fill("agent");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/machines\/agent-2$/u);
  await expect(page.getByRole("heading", { name: "agent-2" })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/machines\/agent-2$/u);
  await expect(page.getByRole("heading", { name: "agent-2" })).toBeVisible();
});

test("the open palette is axe-clean on phone and desktop in both themes", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(console.url);
  // oxlint-disable no-await-in-loop -- each viewport/theme is checked serially with one palette instance.
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ height: 900, width });
      await page.locator(".shell").evaluate((shell, value) => {
        shell.dataset.theme = value;
      }, theme);
      await page.getByRole("button", { name: /Search/u }).click();
      await expect(
        page.getByRole("dialog", { name: "Command palette" })
      ).toBeVisible();
      const results = await new AxeBuilder({ page })
        .include('[role="dialog"]')
        .analyze();
      expect(results.violations, `${theme} at ${width}px`).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`palette-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
  }
});
