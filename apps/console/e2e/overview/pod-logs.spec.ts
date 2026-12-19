import { mkdirSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Pod logs are on-demand, bounded, searchable and identity scoped", async ({
  console,
  logsDeniedConsole,
  page,
}, testInfo) => {
  const detail = `${console.url}/pods/sandbox/mixed-ready`;
  await page.goto(detail);
  const diagnostics = page.getByRole("region", { name: "Diagnostics" });
  const open = diagnostics.getByRole("button", { name: "Open logs" });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(diagnostics).toContainText("synthetic container message 100");
  await expect(diagnostics).toContainText("bounded tail 100 · following");

  const output = diagnostics.getByLabel("Redacted container logs");
  await diagnostics
    .getByRole("button", { name: "Clear logs and close" })
    .focus();
  await page.keyboard.press("Tab");
  await expect(output).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => output.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);

  const container = diagnostics.getByRole("combobox", {
    name: "Log container",
  });
  await container.selectOption("sidecar");
  await expect(diagnostics).toContainText("synthetic container message 100");
  const search = diagnostics.getByRole("searchbox", {
    name: "Search displayed log lines",
  });
  await search.fill("message 40");
  await expect(diagnostics).toContainText("synthetic container message 40");
  await expect(diagnostics).not.toContainText("synthetic container message 39");
  expect(page.url()).not.toContain("message%2040");
  await page.reload();
  const reloaded = page.getByRole("region", { name: "Diagnostics" });
  await expect(reloaded).toContainText("Logs open only on request");
  await reloaded.getByRole("button", { name: "Open logs" }).click();
  await expect(reloaded).toContainText("synthetic container message 100");

  await reloaded.getByRole("button", { name: "Pause follow" }).click();
  await expect(
    reloaded.getByRole("button", { name: "Resume follow" })
  ).toBeVisible();
  await reloaded
    .getByRole("combobox", { name: "Log source" })
    .selectOption("previous");
  await expect(reloaded).toContainText(
    "No previous container log is available."
  );
  await reloaded.getByRole("button", { name: "Clear logs and close" }).click();
  await expect(
    reloaded.getByRole("button", { name: "Open logs" })
  ).toBeVisible();

  await page.goto(`${logsDeniedConsole.url}/pods/sandbox/mixed-ready`);
  const denied = page.getByRole("region", { name: "Diagnostics" });
  await denied.getByRole("button", { name: "Open logs" }).click();
  await expect(denied).toContainText("Pod log access was denied");
  await expect(denied).not.toContainText("fixture: pod log access denied");

  mkdirSync(testInfo.outputPath("screens"), { recursive: true });
  // oxlint-disable no-await-in-loop -- each width/theme is captured and audited in sequence.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${logsDeniedConsole.url}/pods/sandbox/mixed-ready`);
      const diagnosticsPanel = page.getByRole("region", {
        name: "Diagnostics",
      });
      await diagnosticsPanel.getByRole("button", { name: "Open logs" }).click();
      await expect(diagnosticsPanel).toContainText("Pod log access was denied");
      const themeButton = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await themeButton.click();
      }
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`screens/pod-logs-${theme}-${width}.png`),
      });
      const result = await new AxeBuilder({ page }).analyze();
      expect(result.violations).toEqual([]);
    }
  }
});
