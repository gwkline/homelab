import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("global search labels colliding loaded pod names by namespace and opens the selected target", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search commands" });
  await expect(input).toBeFocused();
  await input.fill("Namespace: agents");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/namespaces\/agents$/u);
  await expect(page.getByText(/observed pods fully ready/u)).toBeVisible();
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
