import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import { primitiveInventory } from "./primitive-inventory.ts";

test("every design export is classified and visual exports point to Gallery examples", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  // oxlint-disable no-await-in-loop -- each rendered section is checked sequentially.
  for (const entry of primitiveInventory) {
    if (entry.kind === "visual") {
      expect(
        entry.gallerySection,
        `${entry.exportPath} needs a Gallery section`
      ).not.toBeNull();
      await expect(
        page.locator(`section[aria-label="${entry.gallerySection}"]`)
      ).toHaveCount(1);
    } else {
      expect(
        entry.gallerySection,
        `${entry.exportPath} is a nonvisual export`
      ).toBeNull();
    }
  }
  // oxlint-enable no-await-in-loop
  // A helper is intentionally not given a visual example; the browser page
  // itself remains the source of truth for rendered examples.
  expect(
    primitiveInventory
      .filter(({ kind }) => kind === "helper")
      .map(({ exportPath }) => exportPath)
  ).toEqual(["./Icon", "./Page"]);
  expect(
    primitiveInventory
      .filter(({ kind }) => kind === "missing-example")
      .map(({ exportPath }) => exportPath)
  ).toEqual(["./DataTable/SavedFilters", "./LineChart", "./ResultSummary"]);
});

test("keyboard focus is visible on representative interactive primitives", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/gallery`);
  const targets = [
    page.getByRole("button", { exact: true, name: "Restart" }).first(),
    page.getByRole("tab", { name: "Overview" }),
    page.getByRole("combobox", { name: "Theme" }).first(),
    page.getByRole("button", { name: "Compact density" }),
  ];
  // oxlint-disable no-await-in-loop -- focus targets are traversed serially.
  for (const target of targets) {
    await page.keyboard.press("Tab");
    await target.focus();
    const hasTokenFocus = await target.evaluate((element) => {
      const style = getComputedStyle(element);
      const token = document.createElement("span");
      token.style.color = "var(--accent)";
      document.body.append(token);
      const expected = getComputedStyle(token).color;
      token.remove();
      return (
        style.outlineStyle !== "none" &&
        style.outlineWidth !== "0px" &&
        style.outlineColor === expected
      );
    });
    expect(
      hasTokenFocus,
      `focus indicator for ${await target.getAttribute("class")}`
    ).toBe(true);
  }
  // oxlint-enable no-await-in-loop
  const tableViewport = page
    .locator(".table-viewport.data-table-narrow-table")
    .first();
  await tableViewport.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tableViewport).toBeFocused();
  const tableHasTokenFocus = await tableViewport.evaluate((element) => {
    const style = getComputedStyle(element);
    const token = document.createElement("span");
    token.style.color = "var(--accent)";
    document.body.append(token);
    const expected = getComputedStyle(token).color;
    token.remove();
    return style.outlineColor === expected && style.outlineWidth !== "0px";
  });
  expect(tableHasTokenFocus).toBe(true);
  const paletteTrigger = page.getByRole("button", {
    name: "Search ⌘/Ctrl K",
  });
  await paletteTrigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  const outline = await dialog.evaluate((element) => {
    const input = element.querySelector("input");
    if (input === null) {
      return false;
    }
    const style = getComputedStyle(input);
    const token = document.createElement("span");
    token.style.color = "var(--accent)";
    document.body.append(token);
    const expected = getComputedStyle(token).color;
    token.remove();
    return (
      style.outlineStyle !== "none" &&
      style.outlineWidth !== "0px" &&
      style.outlineColor === expected
    );
  });
  expect(outline).toBe(true);
  await page.keyboard.press("Escape");
  await page.goto(`${console.url}/gallery`);
  const galleryControls = page
    .locator(
      'main[aria-label="Design gallery"] button, main[aria-label="Design gallery"] a[href], main[aria-label="Design gallery"] input:not([type="hidden"]), main[aria-label="Design gallery"] select, main[aria-label="Design gallery"] textarea, main[aria-label="Design gallery"] [role="button"], main[aria-label="Design gallery"] [role="tab"], main[aria-label="Design gallery"] [role="combobox"], main[aria-label="Design gallery"] [tabindex]:not([tabindex="-1"])'
    )
    .filter({ visible: true });
  const controlCount = await galleryControls.count();
  // oxlint-disable no-await-in-loop -- each visible Gallery control gets a keyboard focus check.
  for (let index = 0; index < controlCount; index += 1) {
    const control = galleryControls.nth(index);
    if (await control.isDisabled().catch(() => false)) {
      continue;
    }
    await control.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(control).toBeFocused();
    const hasVisibleTokenRing = await control.evaluate((element) => {
      const style = getComputedStyle(element);
      const token = document.createElement("span");
      token.style.color = "var(--accent)";
      document.body.append(token);
      const expected = getComputedStyle(token).color;
      token.remove();
      return (
        element.matches(":focus-visible") &&
        style.outlineColor === expected &&
        style.outlineWidth !== "0px"
      );
    });
    expect(
      hasVisibleTokenRing,
      `keyboard focus ring on Gallery control ${index + 1}`
    ).toBe(true);
  }
  // oxlint-enable no-await-in-loop
});

test("modal palette contains focus and returns it to its opener", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const trigger = page.getByRole("button", { name: /Search/u });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  const search = page.getByRole("combobox", { name: "Search commands" });
  await expect(search).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(search).toBeVisible();
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.contains(document.activeElement))
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("drawer enters, stays nonmodal, closes on Escape, and returns focus", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  const trigger = page.getByRole("button", { name: "Open drawer preview" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "web-01" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("aria-modal", "false");
  await expect(drawer).toBeFocused();
  const focusUsesAccent = await drawer.evaluate((element) => {
    const style = getComputedStyle(element);
    const token = document.createElement("span");
    token.style.color = "var(--accent)";
    document.body.append(token);
    const expected = getComputedStyle(token).color;
    token.remove();
    return style.outlineColor === expected && style.outlineWidth !== "0px";
  });
  expect(focusUsesAccent).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("tabs, select, command palette and icon controls expose keyboard state and names", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  const tab = page.getByRole("tab", { name: "Overview" });
  await tab.focus();
  await expect(tab).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const workloads = page.getByRole("tab", { name: "Workloads" });
  await expect(workloads).toBeFocused();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(workloads).toHaveAttribute("aria-selected", "false");

  const select = page.getByRole("combobox", { name: "Theme" }).first();
  await select.focus();
  await page.keyboard.press("Enter");
  const light = page.getByRole("option", { name: "Light" });
  await expect(light).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(light).toHaveAttribute("data-highlighted", "");
  await page.keyboard.press("Escape");

  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await input.fill("");
  const activeBefore = await palette
    .getByRole("option", { selected: true })
    .getAttribute("id");
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("status")).toContainText("results");
  await expect
    .poll(() =>
      palette.getByRole("option", { selected: true }).getAttribute("id")
    )
    .not.toBe(activeBefore);
  await expect(
    palette.getByRole("option", { selected: true })
  ).toHaveAccessibleName(/.+/u);
  await page.keyboard.press("Escape");
  await page.goto(`${console.url}/gallery`);

  const icon = page
    .getByRole("button", { exact: true, name: "Restart" })
    .nth(1);
  await expect(icon).toHaveAccessibleName("Restart");
  await icon.hover();
  await expect(
    page
      .locator(".icon-button-tip[data-open]")
      .filter({ hasText: "Restart" })
      .last()
  ).toBeVisible();
});

test("interactive gallery stays axe-clean in both themes and viewport sizes", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/gallery`);
  // oxlint-disable no-await-in-loop -- themes and viewports are checked serially.
  // oxlint-disable-next-line no-await-in-loop -- viewport and theme screenshots are sequential.
  for (const width of [390, 1280]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ height: 900, width });
      await page.locator(".shell").evaluate((shell, value) => {
        shell.dataset.theme = value;
        document.documentElement.dataset.theme = value;
      }, theme);
      const result = await new AxeBuilder({ page })
        .include('main [aria-label="Design gallery"]')
        .analyze();
      expect(result.violations, `${theme} at ${width}px`).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`gallery-${theme}-${width}.png`),
      });
    }
  }
  // oxlint-enable no-await-in-loop
});
