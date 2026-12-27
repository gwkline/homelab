import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Events timeline filters and links to current Pod issues", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { name: "Activity" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/events$/u);
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await expect(page.locator(".events-freshness")).toContainText("events");
  const backoff = page
    .locator(".events-card")
    .filter({ hasText: "35 reports" });
  await expect(backoff).toHaveCount(1);
  await expect(backoff.getByText("35 reports")).toBeVisible();
  await expect(backoff.getByRole("link", { name: "crashy" })).toHaveAttribute(
    "href",
    "/pods/sandbox/crashy"
  );
  await backoff.getByText("Details").click();
  const inspector = page.getByRole("region", { name: "Retry delayed" });
  await expect(
    inspector.getByRole("link", { name: "Open instance" })
  ).toHaveAttribute("href", "/pods/sandbox/crashy");
  await expect(
    inspector.getByRole("link", { name: "Current instance issues" })
  ).toHaveAttribute("href", /\/issues\?filter=crashy&namespace=sandbox/u);
  await expect(inspector.getByRole("link", { name: "Live logs" })).toHaveCount(
    0
  );
  await expect(page.getByText("1 report", { exact: true })).toHaveCount(0);
  await inspector
    .getByRole("link", { name: "Current instance issues" })
    .click();
  await expect(page).toHaveURL(/\/issues\?filter=crashy&namespace=sandbox/u);
  await page.locator(".issues-row").filter({ hasText: "crashy" }).click();
  await page
    .getByRole("link", { name: "Related activity for sandbox/crashy" })
    .click();
  await expect(page).toHaveURL(
    /\/events\?involved=Pod%2Fcrashy&objectNamespace=sandbox/u
  );
  await expect(page.locator(".events-card")).toHaveCount(1);
  await page.goto(`${console.url}/events`);
  await page.getByText("Filter", { exact: true }).click();

  await page
    .getByRole("combobox", { name: "Event type" })
    .selectOption("Normal");
  await expect(page).toHaveURL(/type=Normal/u);
  await expect(
    page.locator(".events-card").filter({ hasText: "BackOff" })
  ).toHaveCount(0);
  await page.getByRole("combobox", { name: "Event type" }).selectOption("");
  await page
    .getByRole("searchbox", { name: "Involved object" })
    .fill("Pod/crashy");
  await expect(page).toHaveURL(/involved=Pod%2Fcrashy/u);
  await expect(page.locator(".events-card")).toHaveCount(2);
  await expect(
    page.locator(".events-card").filter({ hasText: "Image download delayed" })
  ).toBeVisible();
  await page.reload();
  await expect(page.locator(".events-card")).toHaveCount(2);
});

test("Activity searches visible and technical labels and opens the exact automation", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/events`);
  const search = page.getByRole("textbox", { name: "Search Events" });
  await search.fill("Retry delayed");
  const rows = page.locator(".events-row");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Instance · sandbox");
  await search.fill("Pod/crashy");
  await expect(rows).toHaveCount(2);
  await search.fill("Schedule");
  await expect(
    rows.getByRole("link", { name: "factory-orchestrator" })
  ).toHaveAttribute(
    "href",
    "/jobs/sandbox/CronJob/factory-orchestrator?uid=sandbox-factory-orchestrator-cronjob"
  );
  await search.fill("Run crashy");
  await rows.getByRole("link", { name: "crashy" }).click();
  await expect(page).toHaveURL(
    /jobs\/sandbox\/Job\/crashy\?uid=sandbox-crashy-job$/u
  );
  await page.goBack();
  await expect(search).toHaveValue("Run crashy");
});

test("Events layout fits narrow and wide screens in both themes with no axe findings", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each screenshot needs a stable viewport and theme in the shared page.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/events`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await toggle.click();
      }
      await expect(
        page.getByRole("heading", { name: "Activity" })
      ).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      const screenshot = testInfo.outputPath(`events-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new AxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
      await page.goto(
        `${console.url}/events?involved=Pod%2Fcrashy&objectNamespace=sandbox&objectUid=sandbox-crashy-uid&type=Warning`
      );
      await expect(
        page.getByRole("button", {
          name: "Edit filter Instance crashy · sandbox",
        })
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`scope-${theme}-${width}.png`),
      });
    }
  }
});

test("time selection narrows observed events and preserves scoped filters", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/events?type=Warning&filter=crashy&objectNamespace=sandbox&namespace=sandbox&involved=Pod%2Fcrashy`
  );
  const bars = page.locator(".activity-bars button:enabled");
  await expect(bars).toHaveCount(2);
  await bars.last().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".events-card")).toHaveCount(1);
  await expect(page.getByText("35 reports")).toBeVisible();
  await page.reload();
  await expect(page.locator(".events-card")).toHaveCount(1);
  await page.getByRole("button", { name: /Clear time filter/u }).click();
  await expect(page.locator(".events-card")).toHaveCount(2);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    filter: "crashy",
    involved: "Pod/crashy",
    namespace: "sandbox",
    objectNamespace: "sandbox",
    type: "Warning",
  });
  await page.goto(`${console.url}/events?objectUid=sandbox-crashy-uid`);
  await bars.first().click();
  await expect(page).toHaveURL(/interval=/u);
  await expect(page).toHaveURL(/objectUid=sandbox-crashy-uid/u);
  await page.getByText("Details", { exact: true }).click();
  await expect(page.getByText("BackOff", { exact: true })).toBeVisible();
  await expect(page.getByText(/Fixture detail/u)).toHaveCount(0);
});

test("reconnecting activity keeps the last observed rows visible", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/events", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll('"status":"live"', '"status":"reconnecting"')
          : frame
      )
    );
  });
  await page.goto(`${console.url}/events`);
  await expect(
    page.getByText(/Reconnecting · showing the last update/u)
  ).toBeVisible();
  await expect(page.locator(".events-card")).toHaveCount(5);
});

test("Activity drill-down supports severity segments, object chips, and inspector URL state", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/events`);
  const severity = page.getByRole("group", { name: "Filter by severity" });
  await severity.getByRole("button", { name: /Warnings/u }).click();
  await expect(page).toHaveURL(/type=Warning/u);
  await expect(page.locator(".events-card")).toHaveCount(4);
  await severity.getByRole("button", { name: /All/u }).click();
  await expect(page.locator(".events-card")).toHaveCount(5);

  const objects = page.getByRole("group", { name: "Filter by object" });
  const podChip = objects.getByRole("button", { name: /Instance\s+crashy/u });
  await expect(podChip).toBeVisible();
  await podChip.click();
  await expect(page).toHaveURL(/involved=Pod%2Fcrashy/u);
  await expect(page.locator(".events-card")).toHaveCount(2);

  const detailsBtn = page
    .locator(".events-card")
    .filter({ hasText: "35 reports" })
    .getByRole("button", { name: /Details for/u });
  await detailsBtn.click();
  await expect(page).toHaveURL(/selected=/u);
  const inspector = page.getByRole("region", { name: "Retry delayed" });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText("BackOff", { exact: true })).toBeVisible();
  await expect(
    inspector.getByRole("heading", { name: /Other activity for crashy/u })
  ).toHaveCount(0);

  const inspectorShot = testInfo.outputPath("events-inspector-1280.png");
  mkdirSync(path.dirname(inspectorShot), { mode: 0o700, recursive: true });
  await page.screenshot({ fullPage: true, path: inspectorShot });
  chmodSync(inspectorShot, 0o600);

  await page.reload();
  await expect(inspector).toBeVisible();
  const toggle = page.getByRole("button", { name: /theme/iu });
  if ((await page.locator(".shell").getAttribute("data-theme")) !== "dark") {
    await toggle.click();
  }
  await page.setViewportSize({ height: 900, width: 390 });
  const darkInspectorShot = testInfo.outputPath(
    "events-inspector-dark-390.png"
  );
  await page.screenshot({ fullPage: true, path: darkInspectorShot });
  chmodSync(darkInspectorShot, 0o600);
  const darkAccessibility = await new AxeBuilder({ page }).analyze();
  expect(darkAccessibility.violations).toEqual([]);
  await inspector
    .getByRole("button", { name: /Back to list|Close Retry delayed/u })
    .click();
  await expect(page).not.toHaveURL(/selected=/u);
  await expect(detailsBtn).toBeFocused();
});
