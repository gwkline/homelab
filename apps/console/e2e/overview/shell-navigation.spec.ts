import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("mobile hamburger opens a left drawer without pushing the page", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 820, width: 390 });
  await page.goto(console.url);
  const menu = page.locator(".mobile-menu-toggle");
  const navigation = page.getByRole("navigation", { name: "Console" });
  const main = page.locator(".main-col");
  await expect(menu).toBeVisible();
  await expect(navigation).toBeHidden();
  const buttonBounds = await menu.boundingBox();
  const before = await main.boundingBox();
  expect(buttonBounds).not.toBeNull();
  expect(buttonBounds?.x).toBeLessThan(20);
  expect(buttonBounds?.width).toBeGreaterThanOrEqual(44);
  expect(buttonBounds?.height).toBeGreaterThanOrEqual(44);
  await expect(menu.locator("svg use")).toHaveAttribute("href", "#icon-menu");

  await menu.focus();
  await page.keyboard.press("Enter");
  const close = navigation.getByRole("button", { name: "Close menu" });
  await expect(close).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(navigation.getByRole("link", { name: "Apps" })).toBeVisible();
  const drawer = await navigation.boundingBox();
  const after = await main.boundingBox();
  expect(drawer?.x).toBe(0);
  expect(drawer?.y).toBe(0);
  expect(drawer?.height).toBe(820);
  expect(drawer?.width).toBeLessThan(390);
  expect(after).toEqual(before);

  // Tabbing wraps within the drawer; Escape closes and restores focus.
  await page.keyboard.press("Shift+Tab");
  await expect(
    navigation.getByRole("link", { name: "Knowledge" })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(navigation).toBeHidden();

  await menu.click();
  await page
    .locator(".mobile-menu-backdrop")
    .click({ position: { x: 380, y: 400 } });
  await expect(navigation).toBeHidden();
  await expect(menu).toBeFocused();

  await menu.click();
  await close.click();
  await expect(navigation).toBeHidden();
  await expect(menu).toBeFocused();

  await menu.click();
  await navigation.getByRole("link", { name: "Networking" }).click();
  await expect(page).toHaveURL(/\/services/u);
  await expect(navigation).toBeHidden();
});

test("drawer is accessible at phone sizes and desktop retains the sidebar", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 700, width: 320 });
  await page.goto(console.url);
  const menu = page.getByRole("button", { name: "Open menu" });
  const nav = page.getByRole("navigation", { name: "Console" });
  await menu.click();
  // oxlint-disable no-await-in-loop -- one page is checked serially in each theme.
  for (const theme of ["light", "dark"] as const) {
    await page.locator(".shell").evaluate((shell, value) => {
      shell.dataset.theme = value;
    }, theme);
    const results = await new AxeBuilder({ page })
      .include("#console-navigation")
      .analyze();
    expect(results.violations, theme).toEqual([]);
  }
  const links = nav.locator(".sidebar-link");
  await expect(links).toHaveCount(11);
  const bounds = await links.evaluateAll((items) =>
    items.map((item) => {
      const { height, width, x } = item.getBoundingClientRect();
      return { height, right: x + width, x };
    })
  );
  expect(
    bounds.every(
      ({ height, right, x }) => height >= 40 && x >= 0 && right <= 320
    )
  ).toBe(true);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ height: 800, width: 1280 });
  await expect(nav).toBeVisible();
  await expect(menu).toBeHidden();
  await expect(nav.getByRole("button", { name: "Close menu" })).toBeHidden();
});
