import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("VIS-07 narrow Machines cards retain labels, actions, and keyboard sorting", async ({
  console,
  page,
}) => {
  // oxlint-disable no-await-in-loop -- widths use the same page sequentially.
  for (const width of [320, 390]) {
    await page.setViewportSize({ height: 900, width });
    await page.goto(`${console.url}/machines`);
    const cards = page.locator(".machines-narrow .data-table-card");
    await expect(cards).toHaveCount(5);
    const first = cards.first();
    await expect(first.locator(".data-table-card-title")).toBeVisible();
    await expect(first.getByText("Status", { exact: true })).toBeVisible();
    await expect(first.getByText("Roles", { exact: true })).toBeVisible();
    await expect(first.getByText("CPU", { exact: true })).toBeVisible();
    await expect(first.getByText("Memory", { exact: true })).toBeVisible();
    await expect(
      first.getByText("PVC utilization", { exact: true })
    ).toBeVisible();
    const details = first.locator("summary");
    await expect(details).toBeVisible();

    const sort = page.getByRole("button", { name: "Sort by Machine" });
    await sort.focus();
    await page.keyboard.press("Enter");
    await expect(sort).toHaveAttribute("aria-pressed", "true");
    await expect(sort).toContainText("↑");
    const ascendingTitle = await cards
      .first()
      .locator(".data-table-card-title")
      .textContent();
    await page.keyboard.press("Enter");
    await expect(sort).toContainText("↓");
    const descendingTitle = await cards
      .first()
      .locator(".data-table-card-title")
      .textContent();
    expect(descendingTitle).not.toBe(ascendingTitle);

    await details.focus();
    await page.keyboard.press("Enter");
    await expect(first.getByText("CPU capacity")).toBeVisible();
    await expect(first.getByText("Memory capacity")).toBeVisible();
  }
  // oxlint-enable no-await-in-loop
});
