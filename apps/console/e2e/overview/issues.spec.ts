import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { reconnectingPods } from "../harness/baseline.ts";
import { test } from "../parity/harness.ts";

test("Pod issues navigation, route filters, reload and Pod detail links", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page
    .getByRole("navigation", { name: "Console" })
    .getByRole("link", { name: "Issues" })
    .click();
  await expect(page).toHaveURL(/\/issues$/u);
  await expect(page.getByRole("heading", { name: "Issues" })).toBeVisible();
  const row = page.locator(".issues-row").filter({ hasText: "crashy" });
  const reason = page
    .getByRole("button", { name: /Keeps restarting after exiting/u })
    .first();
  await expect(reason).toHaveText(/Keeps restarting after exiting1/u);
  await reason.click();
  await expect(page).toHaveURL(/reason=restarting/u);
  await expect(page.locator(".issues-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByText("Filters", { exact: true }).click();
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await page
    .getByRole("combobox", { name: "Issue filter" })
    .selectOption("unhealthy");
  const input = page.getByRole("textbox", { name: "Search pod issues" });
  await input.fill("no-such-instance");
  await expect(page.getByText(/No matching issues/u)).toBeVisible();
  await input.fill("crashy");
  await expect(page).toHaveURL(/namespace=sandbox/u);
  await expect(page).toHaveURL(/status=unhealthy/u);
  await expect(page).toHaveURL(/filter=crashy/u);
  await expect(row).not.toContainText("CrashLoopBackOff");
  await row.press("Enter");
  const inspector = page.getByRole("region", { name: "crashy" });
  await expect(inspector).toBeFocused();
  await expect(inspector).toContainText("Check the previous exit code");
  await expect(inspector.getByRole("link").first()).toHaveText(
    "Open instance diagnostics"
  );
  await expect(
    inspector.getByRole("link", { name: "agent-2" })
  ).toHaveAttribute("href", "/machines/agent-2");
  await expect(
    inspector.getByRole("link", { exact: true, name: "sandbox" })
  ).toHaveAttribute("href", "/namespaces/sandbox");
  await expect(inspector.getByText("CrashLoopBackOff")).toBeHidden();
  await inspector.getByText("Technical details").click();
  await expect(inspector.getByText("CrashLoopBackOff")).toBeVisible();
  await expect(inspector).toContainText("Restarts observed4");
  await expect(page).toHaveURL(/selected=/u);
  await page.reload();
  await expect(inspector).toBeFocused();
  await inspector
    .getByRole("link", { name: "Open instance diagnostics" })
    .click();
  await expect(page).toHaveURL(/\/pods\/sandbox\/crashy$/u);
  await page.goBack();
  await expect(inspector).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(page).not.toHaveURL(/selected=/u);
});

test("unassigned instances lead to activity without a machine link", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/issues?filter=panel`);
  await page.locator(".issues-row").filter({ hasText: "panel" }).click();
  const inspector = page.getByRole("region", { name: "panel" });
  await expect(inspector).toContainText("Not assigned");
  await expect(inspector.locator('a[href^="/machines/"]')).toHaveCount(0);
  const activity = inspector.getByRole("link").first();
  await expect(activity).toHaveText("Related activity");
  await activity.click();
  await expect(page).toHaveURL(/objectUid=sandbox-panel-uid/u);
  await page.goBack();
  await expect(inspector).toBeFocused();
});

test("Pod issues reports denied access and offers a retry", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(
    `${deniedConsole.url}/issues?namespace=sandbox&status=unhealthy`
  );
  await expect(page.getByRole("alert")).toContainText(
    "No access to instance data"
  );
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
  await page.getByRole("link", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "No access to instance data"
  );
});

test("Pod issues stays usable at mobile widths in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each screenshot needs a stable viewport and theme in the shared page.
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/issues`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const current = await page.locator(".shell").getAttribute("data-theme");
      if (current !== theme) {
        await toggle.click();
      }
      await expect(page.getByRole("heading", { name: "Issues" })).toBeVisible();
      await expect(page.locator(".issues-row").first()).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      if (width === 390 || width === 1280) {
        const screenshot = testInfo.outputPath(
          `pod-issues-${theme}-${width}.png`
        );
        mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
        await page.screenshot({ fullPage: true, path: screenshot });
        chmodSync(screenshot, 0o600);
        const accessibility = await new AxeBuilder({ page }).analyze();
        expect(accessibility.violations).toEqual([]);
        await page.locator(".issues-row").filter({ hasText: "crashy" }).click();
        await expect(
          page.getByRole("region", { name: "crashy" })
        ).toBeFocused();
        await page.screenshot({
          path: testInfo.outputPath(`inspector-${theme}-${width}.png`),
        });
        const selectedReport = await new AxeBuilder({ page }).analyze();
        expect(selectedReport.violations).toEqual([]);
        await page.getByRole("button", { name: "Back to list" }).click();
        await expect(
          page.locator(".issues-row").filter({ hasText: "crashy" })
        ).toBeFocused();
      }
    }
  }
});

test("issues distinguish the last observation from live counts", async ({
  console,
  page,
}, testInfo) => {
  await reconnectingPods(page);
  await page.goto(`${console.url}/issues`);
  await expect(
    page.getByText(/Instance updates paused · Last known at/u)
  ).toBeVisible();
  await expect(page.getByText("29 at last check")).toBeVisible();
  await expect(page.getByText("29 affected")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("paused.png") });
});
