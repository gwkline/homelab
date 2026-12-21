import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("finding an earlier run preserves the schedule’s latest result", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/jobs?filter=nightly-run-42`);
  const schedule = page
    .locator(".jobs-card")
    .filter({ hasText: "nightly-run" });
  await expect(schedule.locator(".jobs-result")).toHaveText("Running");
  await expect(
    schedule.getByRole("link", { name: "nightly-run-43" })
  ).toHaveAttribute("href", /uid=fixture-job-43/u);
});

test("schedule history explains confirmed failures and links to the exact run", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/jobs", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) => {
      if (typeof frame === "string" && frame.includes("fixture-job-failed")) {
        socket.send(
          frame.replaceAll(
            '"ownerKind":null,"ownerName":null,"ownerUid":null',
            '"ownerKind":"CronJob","ownerName":"nightly-run","ownerUid":"fixture-cron-nightly"'
          )
        );
      } else {
        socket.send(frame);
      }
    });
  });
  await page.goto(
    `${console.url}/jobs/sandbox/CronJob/nightly-run?uid=fixture-cron-nightly`
  );
  const summary = page.getByRole("region", { name: "Schedule summary" });
  await expect(summary).toContainText("1 failed in the last 3 observed runs");
  await expect(page.locator(".run-history li").first()).toContainText(
    "Retry limit reached"
  );
  await summary.getByRole("link", { name: "reindex-failed · Failed" }).click();
  await expect(page).toHaveURL(/Job\/reindex-failed\?uid=fixture-job-failed/u);
});
