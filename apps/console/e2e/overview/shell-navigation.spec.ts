import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("mobile navigation opens, closes on Escape with focus restored, and follows routes", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 820, width: 390 });
  await page.goto(console.url);
  const menu = page.getByRole("button", { name: "Menu" });
  const navigation = page.getByRole("navigation", { name: "Console" });
  await expect(menu).toBeVisible();
  await expect(navigation).toBeHidden();

  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Close" })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(
    navigation.getByRole("link", { name: "Workloads" })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(navigation).toBeHidden();

  await page.keyboard.press("Enter");
  await navigation.getByRole("link", { name: "Services" }).click();
  await expect(page).toHaveURL(/\/services/u);
  await expect(navigation).toBeHidden();
});
