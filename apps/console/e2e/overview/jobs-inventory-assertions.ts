import { expect } from "playwright/test";
import type { Page } from "playwright/test";

type InventoryStatus = "live" | "permission-denied" | "reconnecting";

export const expectJobsInventoryState = async (
  page: Page,
  jobStatus: InventoryStatus,
  cronJobStatus: InventoryStatus
): Promise<void> => {
  await expect(
    page.getByRole("heading", { exact: true, name: "Automations" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { exact: true, name: "Schedules" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { exact: true, name: "Standalone runs" })
  ).toBeVisible();

  if (jobStatus !== "live") {
    await expect(page.getByText(/Run data · access denied/u)).toBeVisible();
  }
  if (cronJobStatus !== "live") {
    await expect(
      page.getByText(/Schedule data · access denied/u)
    ).toBeVisible();
  }
};
