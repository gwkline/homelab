import { mkdirSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Pod diagnostics distinguish current, previous, recovered and replaced instances", async ({
  console,
  eventsDeniedConsole,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/pods/sandbox/crashy`);
  await expect(page.locator(".pod-state strong")).toHaveText(
    "Keeps restarting after exiting"
  );
  const diagnostics = page.getByRole("region", { name: "Diagnostics" });
  await expect(diagnostics).toContainText("Waiting · CrashLoopBackOff");
  await expect(diagnostics.getByText("Waiting to restart")).toBeVisible();
  await expect(diagnostics.getByText("4 restarts")).toBeVisible();
  await expect(diagnostics.getByText("Stopped · exit code 1")).toBeVisible();
  await expect(
    diagnostics.getByText("Waiting · CrashLoopBackOff")
  ).toBeHidden();
  await diagnostics.getByText("Image and history").first().click();
  await expect(diagnostics.getByText("Previous termination")).toBeVisible();
  await expect(diagnostics).toContainText("Reason");
  await expect(diagnostics).toContainText("Exit code");
  await expect(
    diagnostics.getByRole("button", { name: "Open logs" })
  ).toBeVisible();
  await expect(diagnostics).toContainText("35 reports");
  await expect(diagnostics).toContainText("Retry delayed");
  await expect(diagnostics).not.toContainText("ImagePullBackOff");
  const eventsLink = diagnostics.getByRole("link", {
    name: "View warnings in Activity",
  });
  await eventsLink.focus();
  await expect(eventsLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/events\?/u);
  await expect(page).toHaveURL(/objectUid=sandbox-crashy-uid/u);
  await expect(page).toHaveURL(/objectNamespace=sandbox/u);
  await expect(page).toHaveURL(/type=Warning/u);
  await page.reload();
  await expect(page).toHaveURL(/objectUid=sandbox-crashy-uid/u);
  await page.getByText("Details", { exact: true }).click();
  await expect(page.getByText("BackOff", { exact: true })).toBeVisible();

  await page.goto(`${console.url}/pods/sandbox/recovered`);
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "Running"
  );
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "Previous termination"
  );
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "OOMKilled"
  );
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "137"
  );

  await expect(diagnostics.locator(".pod-previous-exit")).toContainText(
    "Stopped due to low memory · exit code 137"
  );
  await expect(diagnostics.locator(".pod-container-line")).not.toContainText(
    "low memory"
  );

  await page.goto(`${console.url}/pods/sandbox/worker-x`);
  await expect(diagnostics).toBeVisible();
  await expect(diagnostics.locator(".pod-previous-exit")).toHaveCount(0);
  const healthy = page.getByRole("region", { name: "Diagnostics" });
  await expect(healthy).toContainText("No previous termination reported.");
  await expect(healthy).toContainText("No recent warnings for this instance.");

  await page.goto(`${console.url}/pods/sandbox/not-present`);
  const absent = page.getByRole("region", { name: "Diagnostics" });
  await expect(absent).toContainText("isn’t listed");
  await expect(
    absent.getByRole("link", { name: "Search warnings by name" })
  ).toHaveAttribute("href", /objectNamespace=sandbox/u);
  await expect(
    absent.getByRole("link", { name: "Search warnings by name" })
  ).not.toHaveAttribute("href", /objectUid=/u);

  await page.goto(`${eventsDeniedConsole.url}/pods/sandbox/crashy`);
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "No access to warnings"
  );
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "Previous termination"
  );

  mkdirSync(testInfo.outputPath("screens"), { recursive: true });
  // oxlint-disable no-await-in-loop -- viewport and theme are intentionally sequenced for deterministic captures.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/pods/sandbox/crashy`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(
        page.getByRole("region", { name: "Diagnostics" })
      ).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(
          `screens/pod-diagnostics-${theme}-${width}.png`
        ),
      });
      const result = await new AxeBuilder({ page }).analyze();
      expect(result.violations).toEqual([]);
    }
  }
});
