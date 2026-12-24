import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Chat keeps its draft through panel navigation and the Models view", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const chat = page.getByRole("region", { name: "Chat workspace" });
  const main = page.locator("#main");
  const draft = chat.getByRole("textbox", { name: "Your question" });
  await expect(main.getByRole("heading", { name: "Overview" })).toBeVisible();
  await draft.fill("Which machines need attention?");
  await page
    .getByRole("navigation", { name: "Console" })
    .getByRole("link", { name: "Apps" })
    .click();
  const apps = main.getByRole("navigation", { name: "Apps views" });
  await apps.getByRole("link", { name: "Hermes" }).click();
  await expect(main.getByRole("heading", { name: "Hermes" })).toBeVisible();
  await apps.getByRole("link", { name: "T3 Code" }).click();
  await expect(main.getByRole("heading", { name: "T3 Code" })).toBeVisible();
  const views = chat.getByRole("group", { name: "Chat views" });
  await views.getByRole("button", { name: "Models" }).click();
  await expect(chat.getByRole("heading", { name: "Models" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "T3 Code" })).toBeVisible();
  await views.getByRole("button", { name: "Chat" }).click();
  await expect(draft).toHaveValue("Which machines need attention?");
  await page.getByRole("button", { name: "Hide chat" }).click();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Show chat" }).click();
  await expect(draft).toHaveValue("Which machines need attention?");
  await page.screenshot({
    path: testInfo.outputPath("chat-split-desktop.png"),
  });

  await page.setViewportSize({ height: 844, width: 390 });
  await page.getByRole("button", { name: "Show chat" }).click();
  await expect(main).toBeHidden();
  await expect(chat).toBeVisible();
  expect(
    await chat.evaluate((element) => element.scrollWidth <= element.clientWidth)
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("chat-workspace-phone.png"),
  });
  await page.getByRole("button", { name: "Show Console panel" }).click();
  await expect(main.getByRole("heading", { name: "T3 Code" })).toBeVisible();
  await expect(chat).toBeHidden();
});

test("Chat tabs keep panel history, scroll, and URL filters", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 480, width: 1280 });
  await page.goto(console.url);
  const panel = page.locator("#main");
  await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();
  await panel.evaluate((node) => node.scrollTo(0, 200));
  const top = await panel.evaluate((node) => node.scrollTop);
  expect(top).toBeGreaterThan(0);
  const views = page.getByRole("group", { name: "Chat views" });
  await views.getByRole("button", { name: "Models" }).click();
  await expect(page).toHaveURL(console.url);
  await expect.poll(() => panel.evaluate((node) => node.scrollTop)).toBe(top);
  await page.getByRole("link", { exact: true, name: "Machines" }).click();
  await views.getByRole("button", { name: "Chat" }).click();
  await panel.getByRole("textbox", { name: "Filter machines" }).fill("agent");
  await expect(page).toHaveURL(/\/machines\?.*filter=agent/u);
  await page.goBack();
  await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();
});
test("the mobile skip link focuses Chat without hiding it", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(console.url);
  await page.getByRole("button", { name: "Show chat" }).click();
  await page.getByRole("link", { name: "Skip to chat" }).focus();
  await page.keyboard.press("Enter");
  const chat = page.getByRole("region", { name: "Chat workspace" });
  await expect(chat).toBeFocused();
  await expect(page.locator("#main")).toBeHidden();
});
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
    navigation.getByRole("link", { name: "Namespaces" })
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
  await navigation.getByRole("link", { name: "Network" }).click();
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
  await expect(links).toContainText([
    "Chat",
    "Overview",
    "Apps",
    "Storage",
    "Automations",
    "Activity",
    "Issues",
    "Knowledge",
    "Machines",
    "Network",
    "Pods",
    "Namespaces",
  ]);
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

test("missing pages offer search and a direct route home", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/missing-route`);
  await page.getByRole("button", { name: "Search the Console" }).click();
  await expect(
    page.getByRole("combobox", { name: "Search commands" })
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Search the Console" })
  ).toBeFocused();
  await page.getByRole("link", { name: "Go to Overview" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Page not found" })
  ).toBeVisible();
});

test("network links preserve namespace deep links through browser history", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/services/agents/panel`);
  const crumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await crumb.getByRole("link", { name: "Network" }).click();
  await expect(
    page.getByRole("heading", { exact: true, name: "Network" })
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/services\/agents\/panel$/u);
  await expect(crumb.getByText("agents")).toBeVisible();
});

test("navigation groups everyday destinations and keeps technical tools under Advanced", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/no-such-page`);
  const nav = page.getByRole("navigation", { name: "Console" });
  await expect(nav.locator(".sidebar-group-label")).toHaveText([
    "Home",
    "Infrastructure",
    "Advanced",
  ]);
  await expect(
    nav.locator(".sidebar-group").last().getByRole("link")
  ).toHaveText(["Pods", "Namespaces"]);
  // oxlint-disable no-await-in-loop -- one shell changes theme and viewport in sequence.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ height: 820, width });
    if (width === 390) {
      await page.getByRole("button", { name: "Open menu" }).click();
    }
    await expect(nav).toBeVisible();
    for (const theme of ["light", "dark"]) {
      await page.locator(".shell").evaluate((shell, value) => {
        shell.dataset.theme = value;
        document.documentElement.dataset.theme = value;
      }, theme);
      await page.screenshot({
        path: testInfo.outputPath(`navigation-${theme}-${width}.png`),
      });
    }
  }
  // oxlint-enable no-await-in-loop
});

const bounds = (el: Element) => {
  const { x, width } = el.getBoundingClientRect();
  return { width, x };
};

test("machine feed stays separate from search across header breakpoints", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const feed = page.locator(".connection-label");
  await expect(feed).toContainText("Machine feed");
  await expect(feed).toContainText("live");
  // oxlint-disable no-await-in-loop -- resize the same header around each breakpoint.
  for (const width of [320, 390, 720, 721, 896, 897, 1280, 1920]) {
    await page.setViewportSize({ height: 820, width });
    const search = await page.locator(".palette-trigger").evaluate(bounds);
    const status = await feed.evaluate(bounds);
    const theme = await page.locator(".theme-toggle").evaluate(bounds);
    expect(search.x + search.width).toBeLessThan(status.x);
    expect(status.x + status.width).toBeLessThan(theme.x);
    expect(theme.x + theme.width).toBeLessThanOrEqual(width);
  }
  // oxlint-enable no-await-in-loop
});
