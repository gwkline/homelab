import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("the Knowledge fixture can return no matches", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/knowledge`);
  const query = page.getByRole("searchbox");
  await query.fill("fixture-no-matches");
  await query.press("Enter");
  await expect(page.getByText(/No matches/u)).toBeVisible();
  await expect(page.locator(".knowledge-result")).toHaveCount(0);
});
