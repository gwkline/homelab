import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("narrow machine pages follow URL history, filter resets, and live bounds", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 850, width: 390 });
  await page.goto(`${console.url}/machines?pageSize=2`);
  const visibleMachine = (name: string) =>
    page.getByRole("link", { exact: true, name });
  const pageSummary = page.getByText(/Showing .* of .* machines/u);
  await expect(
    page.getByRole("group", { name: "Machine pages" })
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Rows per page" })
  ).toHaveValue("2");
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(pageSummary).toContainText("Showing 1–2 of");

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/u);
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(visibleMachine("agent-3")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/pageSize=2/u);
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await page.goForward();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();

  await page.getByRole("textbox", { name: "Filter machines" }).fill("agent-3");
  await expect(page).toHaveURL(/filter=agent-3/u);
  await expect(page).not.toHaveURL(/page=\d/u);
  await expect(page.getByText("Page 1 of 1")).toBeVisible();
  await page.locator(".filter-disclosure summary").click();
  await page.getByRole("button", { name: "Not ready" }).click();
  await expect(page).toHaveURL(/readiness=not-ready/u);
  await expect(page.getByText("Showing 1–1 of 1 machines")).toBeVisible();
  await page.getByRole("textbox", { name: "Filter machines" }).fill("");
  await expect(page).not.toHaveURL(/filter=/u);
  await expect(page).toHaveURL(/readiness=not-ready/u);
  await expect(page).toHaveURL(/pageSize=2/u);

  await page.goto(`${console.url}/machines?page=99&pageSize=2`);
  await expect(page).toHaveURL(/page=3/u);
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await page
    .getByRole("combobox", { name: "Rows per page" })
    .selectOption("25");
  await expect(page).not.toHaveURL(/page=\d/u);
  await expect(page).toHaveURL(/pageSize=25/u);
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(390);
  await page.goto(`${console.url}/machines?filter=no-match&page=3&pageSize=2`);
  await expect(page).not.toHaveURL(/page=\d/u);
  await expect(page.getByText("0 machines", { exact: true })).toBeVisible();

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/machines?page=2&pageSize=2`);
  const desktopTable = page.getByRole("table", {
    name: "Machines in this cluster",
  });
  await expect(
    desktopTable.getByRole("link", { exact: true, name: "agent-1" })
  ).toBeVisible();
  await expect(
    desktopTable.getByRole("link", { exact: true, name: "server" })
  ).toBeVisible();
});
