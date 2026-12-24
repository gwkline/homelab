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

test("a saved evidence filter does not keep Related activity closed", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/jobs?activity=closed&status=warning`);
  const activity = page.locator(".jobs-activity");
  await expect(activity).not.toHaveAttribute("open");
  await page.getByText("Saved views", { exact: true }).click();
  await page
    .getByRole("textbox", { name: "Saved filter name" })
    .fill("Warnings");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "View saved" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Open filter" }).click();
  await expect(page).not.toHaveURL(/activity=/u);
  await expect(page).toHaveURL(/status=warning/u);
  await expect(activity).toHaveAttribute("open");
});
