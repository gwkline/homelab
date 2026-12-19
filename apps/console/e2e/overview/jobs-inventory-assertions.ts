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
    page.getByRole("heading", { exact: true, name: "Standalone Jobs" })
  ).toBeVisible();

  if (jobStatus === "live" && cronJobStatus === "live") {
    await expect(
      page.getByText("Schedules, latest results and linked activity.", {
        exact: true,
      })
    ).toBeVisible();
    return;
  }

  await expect(
    page.getByText(
      `Job inventory: ${jobStatus} · CronJob inventory: ${cronJobStatus}`,
      { exact: true }
    )
  ).toBeVisible();
};
