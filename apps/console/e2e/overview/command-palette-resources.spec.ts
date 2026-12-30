import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("global search indexes the live namespace inventory, including namespaces without pods", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await input.fill("empty-fixture");
  await expect(
    page.getByRole("option", { name: "Namespace: empty-fixture" })
  ).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/namespaces\/empty-fixture$/u);
  await expect(
    page.getByRole("heading", { exact: true, name: "Pods · 0" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { exact: true, name: "Services · 0" })
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await input.fill("panel");
  const agents = page.getByRole("option", { name: "Pod: agents/panel" });
  const sandbox = page.getByRole("option", { name: "Pod: sandbox/panel" });
  await expect(agents).toBeVisible();
  await expect(sandbox).toBeVisible();
  await input.fill("agents/panel");
  await expect(agents).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(input).toHaveAttribute(
    "aria-activedescendant",
    /palette-result-pod:agents\/panel/u
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pods\/agents\/panel$/u);
  await expect(
    page.getByRole("heading", { exact: true, name: "panel" })
  ).toBeVisible();
});
