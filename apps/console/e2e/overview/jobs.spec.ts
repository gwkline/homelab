import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";
import { expectJobsInventoryState } from "./jobs-inventory-assertions.ts";

const openActivity = (page: Page) =>
  page.getByRole("heading", { name: /^Related activity/u }).click();

test("Jobs page shows observed Job Pods and Job/CronJob Events with URL filters and UID links", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { exact: true, name: "Automations" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/jobs$/u);
  await expectJobsInventoryState(page, "live", "live");
  await openActivity(page);
  const crashy = page.locator(".jobs-card").filter({ hasText: "crashy" });
  await expect(crashy).toBeVisible();
  await crashy.locator("summary").click();
  await expect(crashy.getByText("Warning: BackoffLimitExceeded")).toBeVisible();
  const cron = page
    .locator(".jobs-card")
    .filter({ hasText: "factory-orchestrator" });
  await cron.locator("summary").click();
  await expect(cron.getByText("Normal: SawActiveJob")).toBeVisible();
  await cron.getByRole("link", { name: "factory-orchestrator" }).click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/CronJob\/factory-orchestrator\?uid=sandbox-factory-orchestrator-cronjob/u
  );
  await expect(
    page.getByText("Schedule and suspension status unavailable.")
  ).toBeVisible();
  await page.goto(`${console.url}/jobs`);
  const refreshedCron = page
    .locator(".jobs-card")
    .filter({ hasText: "factory-orchestrator" });
  await openActivity(page);
  await refreshedCron.locator("summary").click();
  await refreshedCron
    .getByRole("link", { name: "Normal: SawActiveJob" })
    .click();
  await expect(page).toHaveURL(
    /\/events\?involved=CronJob%2Ffactory-orchestrator&objectNamespace=sandbox&objectUid=sandbox-factory-orchestrator-cronjob/u
  );
  await expect(page.locator(".events-card")).toHaveCount(1);
  await page.goto(`${console.url}/jobs`);
  await openActivity(page);
  await crashy.getByRole("link", { exact: true, name: "crashy" }).click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/Job\/crashy\?uid=sandbox-crashy-job/u
  );
  await expect(
    page.getByText("Run result and timing unavailable.")
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "crashy" })).toHaveAttribute(
    "href",
    "/pods/sandbox/crashy"
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { exact: true, name: "crashy" })
  ).toBeVisible();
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
  await expect(
    page.locator(".jobs-list").last().locator(".jobs-card")
  ).toHaveCount(1);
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

test("batch inventory shows reported outcomes and CronJob history by owner UID", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/jobs`);
  await expect(page.locator(".jobs-activity")).not.toHaveAttribute("open");
  await expect(page.locator(".run-axis").first()).toBeVisible();
  const failed = page
    .locator(".jobs-card")
    .filter({ hasText: "reindex-failed" });
  await expect(failed.locator(".jobs-result")).toHaveText("Failed");
  const cron = page.locator(".jobs-card").filter({ hasText: "nightly-run" });
  await expect(cron.locator(".jobs-result")).toHaveText("Running");
  await cron.getByRole("link", { exact: true, name: "nightly-run" }).click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/CronJob\/nightly-run\?uid=fixture-cron-nightly/u
  );
  await expect(
    page.locator('[aria-label="Exact timestamp 2026-12-08T02:17:04Z"]')
  ).toBeVisible();
  await expect(page.getByText("Daily at 02:15 (schedule time)")).toBeVisible();
  await page.getByText("Technical details").click();
  await expect(page.getByText("15 2 * * *")).toBeVisible();
  await page.getByText("Technical details").click();
  const summary = page.getByRole("region", { name: "Schedule summary" });
  await expect(summary.locator(".run-strip a")).toHaveText([
    "Succeeded",
    "Running",
  ]);
  await expect(page.locator(".run-history li").last()).toContainText("1m 57s");
  const activeRun = page.getByRole("link", { name: "nightly-run-43" }).first();
  await expect(activeRun).toHaveAttribute("href", /uid=fixture-job-43/u);
  await activeRun.click();
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/Job\/nightly-run-43\?uid=fixture-job-43/u
  );
  const timeline = page.getByRole("list", { name: "Run timeline" });
  await expect(timeline.getByRole("listitem")).toHaveCount(2);
  await expect(
    page.getByRole("link", { exact: true, name: "nightly-run" })
  ).toHaveAttribute("href", /CronJob\/nightly-run\?uid=fixture-cron-nightly/u);
  await page.goBack();
  await page.goBack();
  const history = page.getByRole("link", {
    name: "nightly-run-42 · Succeeded",
  });
  await expect(cron.locator(".run-strip a")).toHaveCount(2);
  await expect(history).toHaveAttribute("href", /uid=fixture-job-42/u);
  await history.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(
    /\/jobs\/sandbox\/Job\/nightly-run-42\?uid=fixture-job-42/u
  );
  await expect(page.getByText("Duration · 1m 57s")).toBeVisible();
  await expect(timeline).toContainText("Completed");
  await page.getByText("Technical details").click();
  await expect(
    page.getByText("Complete: True · CompletionsReached")
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "nightly-run-42-pod" })
  ).toHaveAttribute("href", "/pods/sandbox/nightly-run-42-pod");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "nightly-run-42" })
  ).toBeVisible();
  await page.goto(`${console.url}/jobs/sandbox/Job/deleted-run`);
  await expect(
    page.getByText("This automation is no longer in the observed list.")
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
        page.getByRole("heading", { exact: true, name: "Automations" })
      ).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      const screenshot = testInfo.outputPath(`jobs-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({
        animations: "disabled",
        fullPage: true,
        path: screenshot,
      });
      chmodSync(screenshot, 0o600);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
      await page
        .getByRole("link", { exact: true, name: "nightly-run" })
        .click();
      await expect(
        page.getByRole("heading", { name: "Run history" })
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`schedule-${theme}-${width}.png`),
      });
      const scheduleReport = await new AxeBuilder({ page }).analyze();
      expect(scheduleReport.violations).toEqual([]);
      await page.goto(
        `${console.url}/jobs/sandbox/Job/reindex-failed?uid=fixture-job-failed`
      );
      const summary = page.getByRole("region", { name: "Run summary" });
      await expect(summary).toContainText(
        "Failure reported 4m 58s after start"
      );
      await expect(summary).not.toContainText("Completed");
      await expect(summary.locator("time").last()).toHaveAttribute(
        "datetime",
        "2026-12-08T11:00:00Z"
      );
      await expect(page.getByText("Technical details")).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`job-${theme}-${width}.png`),
      });
      const runReport = await new AxeBuilder({ page }).analyze();
      expect(runReport.violations).toEqual([]);
    }
  }
});

test("denied Pod reports remain separate from the live Event source", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(`${deniedConsole.url}/jobs`);
  await expect(page.getByText(/Instance data · access denied/u)).toBeVisible();
  await expect(page.getByText(/Activity data ·/u)).toHaveCount(0);
  await openActivity(page);
  await page
    .locator(".activity-row")
    .filter({ hasText: "factory-orchestrator" })
    .locator("summary")
    .click();
  await expect(page.getByText("Normal: SawActiveJob")).toBeVisible();
});

test("denied batch APIs keep observed activity available independently", async ({
  jobsDeniedConsole,
  cronJobsDeniedConsole,
  page,
}) => {
  await page.goto(`${jobsDeniedConsole.url}/jobs`);
  await expectJobsInventoryState(page, "permission-denied", "live");
  await expect(page.getByText("History unavailable")).toBeVisible();
  await openActivity(page);
  await page
    .locator(".activity-row")
    .filter({ hasText: "factory-orchestrator" })
    .locator("summary")
    .click();
  await expect(page.getByText("Normal: SawActiveJob")).toBeVisible();
  await page.goto(`${cronJobsDeniedConsole.url}/jobs`);
  await expectJobsInventoryState(page, "live", "permission-denied");
  await openActivity(page);
  await page
    .locator(".activity-row")
    .filter({ hasText: "crashy" })
    .locator("summary")
    .click();
  await expect(page.getByText("Warning: BackoffLimitExceeded")).toBeVisible();
});
