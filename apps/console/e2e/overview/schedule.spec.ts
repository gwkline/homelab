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

test("outcome filters include scheduled and standalone runs and survive reload", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/jobs?namespace=sandbox`);
  const controls = page.getByRole("group", { name: "Filter observed runs" });
  await controls.getByRole("button", { name: /Failed.*1/u }).click();
  await expect(page).toHaveURL(/status=failed/u);
  await expect(page.locator(".run-row")).toHaveCount(1);
  await expect(page.locator(".run-row")).toContainText("Retry limit reached");
  await page.reload();
  await expect(
    controls.getByRole("button", { name: /Failed/u, pressed: true })
  ).toBeVisible();
  await controls.getByRole("button", { name: /Running/u }).click();
  await expect(
    page.getByRole("link", { exact: true, name: "nightly-run-43" })
  ).toHaveAttribute("href", /uid=fixture-job-43/u);
  await page
    .getByRole("textbox", { name: "Search observed batch activity" })
    .fill("reindex");
  await expect(
    page.getByText("No observed runs match this outcome.")
  ).toBeVisible();
  await controls.getByRole("button", { name: /Failed/u }).click();
  await expect(
    page.getByRole("link", { exact: true, name: "reindex-failed" })
  ).toBeVisible();
  await controls.getByRole("button", { name: /Failed/u }).click();
  await expect(page.getByRole("heading", { name: "Schedules" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("namespace")).toBe("sandbox");
});

test("a denied run feed never claims zero failed runs", async ({
  jobsDeniedConsole,
  page,
}) => {
  await page.goto(`${jobsDeniedConsole.url}/jobs?status=failed`);
  await expect(page.getByText("Run data unavailable.")).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Filter observed runs" })
  ).toHaveCount(0);
  await expect(page.locator(".jobs-source")).toContainText(
    "Run data · access denied"
  );
});
