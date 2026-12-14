import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Jobs page shows observed Job Pods and Job/CronJob Events with URL filters and UID links", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { name: "Jobs & CronJobs" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/jobs$/u);
  await expect(
    page.getByText("Observed activity only", { exact: false })
  ).toBeVisible();
  await expect(
    page.getByText(/batch\/jobs or batch\/cronjobs list\/watch/u)
  ).toBeVisible();
  const crashy = page.locator(".jobs-card").filter({ hasText: "Job crashy" });
  await expect(crashy).toBeVisible();
  await expect(crashy.getByText("Warning: BackoffLimitExceeded")).toBeVisible();
  const cron = page
    .locator(".jobs-card")
    .filter({ hasText: "CronJob factory-orchestrator" });
  await expect(cron.getByText("Normal: SawActiveJob")).toBeVisible();
  await cron
    .getByRole("link", { name: "CronJob factory-orchestrator" })
    .click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/CronJob\/factory-orchestrator\?uid=sandbox-factory-orchestrator-cronjob/u
  );
  await expect(page.getByText("Schedule and suspension")).toBeVisible();
  await expect(
    page.getByText("Unavailable without CronJob inventory")
  ).toBeVisible();
  await page.goto(`${console.url}/jobs`);
  const refreshedCron = page
    .locator(".jobs-card")
    .filter({ hasText: "CronJob factory-orchestrator" });
  await refreshedCron
    .getByRole("link", { name: "Normal: SawActiveJob" })
    .click();
  await expect(page).toHaveURL(
    /\/events\?involved=CronJob%2Ffactory-orchestrator&objectNamespace=sandbox&objectUid=sandbox-factory-orchestrator-cronjob/u
  );
  await expect(page.locator(".events-card")).toHaveCount(1);
  await page.goto(`${console.url}/jobs`);
  await crashy.getByRole("link", { name: "Job crashy" }).click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/Job\/crashy\?uid=sandbox-crashy-job/u
  );
  await expect(page.getByText("Job start time")).toBeVisible();
  await expect(
    page.getByText("Unavailable without Job inventory").first()
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "crashy" })).toHaveAttribute(
    "href",
    "/pods/sandbox/crashy"
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Job crashy" })).toBeVisible();
  await page.goto(`${console.url}/jobs`);
  await page.getByText("Filters", { exact: true }).click();
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await page
    .getByRole("combobox", { name: "Observed evidence" })
    .selectOption("warning");
  await expect(page).toHaveURL(/status=warning/u);
  await expect(page.locator(".jobs-card")).toHaveCount(1);
  await page
    .getByRole("textbox", { name: "Search observed batch activity" })
    .fill("SawActiveJob");
  await expect(page).toHaveURL(/filter=SawActiveJob/u);
  await expect(
    page.getByText("No observed activity matches these filters.")
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("No observed activity matches these filters.")
  ).toBeVisible();
});

test("Jobs layout and denied Pod source retain honest Events in both themes and viewport sizes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- capture each viewport and theme sequentially on one page.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/jobs`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const currentTheme = await page
        .locator(".shell")
        .getAttribute("data-theme");
      if (currentTheme !== theme) {
        await toggle.click();
      }
      await expect(
        page.getByRole("heading", { name: "Jobs & CronJobs" })
      ).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      const screenshot = testInfo.outputPath(`jobs-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
});

test("denied Pod reports remain separate from the live Event source", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(`${deniedConsole.url}/jobs`);
  await expect(
    page.getByText(/Job-owned Pod source: access denied/u)
  ).toBeVisible();
  await expect(
    page.getByText(/Job\/CronJob Event source: live/u)
  ).toBeVisible();
  await expect(page.getByText("Normal: SawActiveJob")).toBeVisible();
});
