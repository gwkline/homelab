import AxeBuilder from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("the shell palette opens from its shortcut and restores focus on Escape", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const trigger = page.getByRole("button", { name: /Search/u });
  await trigger.click();
  const input = page.getByRole("textbox", { name: "Search commands" });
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

test("the open palette is axe-clean on phone and desktop in both themes", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(console.url);
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ height: 900, width });
      await page.locator(".shell").evaluate((shell, value) => {
        shell.setAttribute("data-theme", value);
      }, theme);
      await page.getByRole("button", { name: /Search/u }).click();
      await expect(
        page.getByRole("dialog", { name: "Command palette" })
      ).toBeVisible();
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations, `${theme} at ${width}px`).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`palette-${theme}-${width}.png`),
      });
      await page.keyboard.press("Escape");
    }
  }
});
