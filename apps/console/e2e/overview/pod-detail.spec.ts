import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("namespaced pod details distinguish duplicate names and expose observed state", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/pods?namespace=sandbox&filter=panel&sort=phase&page=1`
  );
  await page.getByRole("link", { exact: true, name: "panel" }).click();
  await expect(page).toHaveURL(/\/pods\/sandbox\/panel\?/u);
  await expect(
    page.getByRole("heading", { exact: true, name: "panel" })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Conditions" })).toBeVisible();
  await expect(page.getByText("PodScheduled")).toBeVisible();
  await expect(page.getByText("Unschedulable").first()).toBeVisible();
  await expect(page.getByText(/unavailable/iu).first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Pods · sandbox" })
  ).toHaveAttribute(
    "href",
    /filter=panel.*namespace=sandbox.*page=1.*sort=phase/u
  );
  await expect(
    page.getByRole("link", { exact: true, name: "Namespace sandbox" })
  ).toHaveAttribute("href", "/namespaces/sandbox");
  await page.reload();
  await expect(page.getByText("Unschedulable").first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/namespace=sandbox.*filter=panel.*sort=phase/u);
  await expect(page.getByRole("textbox", { name: "Search pods" })).toHaveValue(
    "panel"
  );
  await page.getByRole("link", { exact: true, name: "panel" }).click();
  await expect(page).toHaveURL(/\/pods\/sandbox\/panel\?/u);
  await page.goto(`${console.url}/pods/agents/panel`);
  await expect(
    page.getByRole("heading", { exact: true, name: "panel" })
  ).toBeVisible();
  await expect(page.getByText("Unschedulable")).toHaveCount(0);
  await expect(
    page.getByRole("link", { exact: true, name: "server" })
  ).toBeVisible();
  await page.goto(`${console.url}/pods/sandbox/mixed-ready`);
  await expect(page.locator(".pod-state strong")).toHaveText("Not ready");
  await expect(
    page.getByRole("heading", { exact: true, name: "Containers" })
  ).toBeVisible();
  await expect(page.getByText("main", { exact: true })).toBeVisible();
  await expect(page.getByText("sidecar", { exact: true })).toBeVisible();
  await expect(page.getByText("Ready").first()).toBeVisible();
  await expect(page.getByText("Job crashy · controller")).toBeVisible();
});

test("pod details link from machines and fit narrow keyboard and themed layouts", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/machines/agent-2`);
  const podLink = page.getByRole("link", { exact: true, name: "crashy" });
  await expect(podLink).toBeVisible();
  await podLink.focus();
  await expect(podLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pods\/sandbox\/crashy$/u);
  // oxlint-disable no-await-in-loop -- ordered viewport and theme changes make screenshots deterministic.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/pods/sandbox/mixed-ready`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(page.getByText("Pod details and labels")).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      if (width === 390 || width === 1280) {
        const screenshot = testInfo.outputPath(`pod-${theme}-${width}.png`);
        mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
        await page.screenshot({
          fullPage: true,
          path: screenshot,
        });
        chmodSync(screenshot, 0o600);
        const result = await new AxeBuilder({ page }).analyze();
        expect(result.violations).toEqual([]);
        await page.getByRole("button", { name: "Open logs" }).click();
        await expect(page.getByLabel("Redacted container logs")).toContainText(
          "synthetic container message 100"
        );
        await page.screenshot({
          fullPage: true,
          path: testInfo.outputPath(`logs-${theme}-${width}.png`),
        });
        const logs = await new AxeBuilder({ page }).analyze();
        expect(logs.violations).toEqual([]);
      }
    }
  }
});

test("machine pod section exposes the named region and namespace table used by runtime smoke", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/machines/agent-2`);
  await page.getByRole("button", { exact: true, name: "Panel" }).click();
  const region = page.getByRole("region", { name: "Pods on this machine" });
  await expect(region).toBeVisible();
  const sandbox = region.getByRole("table", {
    name: "Pods in namespace sandbox",
  });
  const rows = sandbox.locator("tbody tr");
  await expect(rows.first()).toContainText("Keeps restarting after exiting");
  await expect(rows.first()).not.toContainText("Running");
  await expect(rows.filter({ hasText: "recovered" })).toContainText("Ready");
  await region.screenshot({ path: testInfo.outputPath("instances-wide.png") });
  await page.setViewportSize({ height: 900, width: 390 });
  await region.screenshot({ path: testInfo.outputPath("instances-phone.png") });
  await region
    .getByRole("button", { name: "Needs attention · 1" })
    .press("Enter");
  const cards = region.locator(".data-table-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("Keeps restarting after exiting");
  await expect(
    cards.first().getByRole("link", { name: "crashy" })
  ).toHaveAttribute("href", "/pods/sandbox/crashy");
  await page.setViewportSize({ height: 900, width: 1280 });
  await expect(rows).toHaveCount(1);
  await region.getByRole("button", { name: /All ·/u }).click();
  await sandbox.getByRole("button", { name: "Sort by Status" }).click();
  await expect(rows.first()).toContainText("Completed");
  await expect(sandbox).toBeVisible();
  await expect(
    sandbox.getByRole("row").filter({ hasText: "crashy" })
  ).toHaveCount(1);
  await expect(
    region.getByRole("table", { name: "Pods on this machine" })
  ).toHaveCount(0);
});

test("missing and denied pod details stay distinct from a healthy absence", async ({
  console,
  deniedConsole,
  page,
}) => {
  await page.goto(`${console.url}/pods/sandbox/not-present`);
  await expect(
    page.getByText("This pod was not found in the live snapshot.")
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to namespace pods" })
  ).toHaveAttribute("href", "/pods?namespace=sandbox");
  await page.goto(`${deniedConsole.url}/pods/sandbox/panel`);
  await expect(
    page.getByText(
      "Pod detail is unavailable because the watch has no current pod record."
    )
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { exact: true, name: "panel" })
  ).toBeVisible();
});
