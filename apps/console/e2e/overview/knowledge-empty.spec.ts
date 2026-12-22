import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("the Knowledge fixture can return no matches", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { exact: true, name: "Knowledge" }).click();
  await expect(page).toHaveURL(/\/knowledge$/u);
  const query = page.getByRole("searchbox");
  await query.fill("fixture baseline");
  await query.press("Enter");
  await expect(page.locator(".knowledge-result")).toHaveCount(2);
  await query.fill("fixture-no-matches");
  await query.press("Enter");
  await expect(page.getByText(/No matches/u)).toBeVisible();
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
});
