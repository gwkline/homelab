import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Related activity keeps its disclosure through Back and clearing a search", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/jobs`);
  const activity = page.locator(".jobs-activity");
  const summary = activity.locator(":scope > summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/activity=open/u);
  const link = activity.getByRole("link", { exact: true, name: "crashy" });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/jobs\/sandbox\/Job\/crashy/u);
  await page.goBack();
  await expect(activity).toHaveAttribute("open");
  await expect(link).toBeFocused();

  const search = page.getByRole("textbox", {
    name: "Search observed batch activity",
  });
  await search.fill("crashy");
  await expect(page).toHaveURL(/filter=crashy/u);
  await search.fill("");
  await expect(page).not.toHaveURL(/filter=/u);
  await expect(activity).toHaveAttribute("open");

  await summary.click();
  await expect(page).toHaveURL(/activity=closed/u);
  await search.fill("crashy");
  await expect(page).toHaveURL(/filter=crashy/u);
  await expect(activity).not.toHaveAttribute("open");
});
