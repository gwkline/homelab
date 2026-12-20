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
  await expect(diagnostics).toContainText("Restarts · 4");
  await diagnostics.getByText("Image and history").first().click();
  await expect(diagnostics.getByText("Previous termination")).toBeVisible();
  await expect(diagnostics).toContainText("Reason");
  await expect(diagnostics).toContainText("Exit code");
  await expect(
    diagnostics.getByRole("button", { name: "Open logs" })
  ).toBeVisible();
  await expect(diagnostics).toContainText("1 retained Warning Event");
  await expect(diagnostics).toContainText("BackOff");
  await expect(diagnostics).not.toContainText("ImagePullBackOff");
  const eventsLink = diagnostics.getByRole("link", {
    name: "Open Warning Events for this Pod instance",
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

  await page.goto(`${console.url}/pods/sandbox/worker-x`);
  const healthy = page.getByRole("region", { name: "Diagnostics" });
  await expect(healthy).toContainText("No previous termination reported.");
  await expect(healthy).toContainText("No recent warnings for this pod.");

  await page.goto(`${console.url}/pods/sandbox/not-present`);
  const absent = page.getByRole("region", { name: "Diagnostics" });
  await expect(absent).toContainText("UID is unknown");
  await expect(
    absent.getByRole("link", { name: "Review Warning Events by Pod name" })
  ).toHaveAttribute("href", /objectNamespace=sandbox/u);
  await expect(
    absent.getByRole("link", { name: "Review Warning Events by Pod name" })
  ).not.toHaveAttribute("href", /objectUid=/u);

  await page.goto(`${eventsDeniedConsole.url}/pods/sandbox/crashy`);
  await expect(page.getByRole("region", { name: "Diagnostics" })).toContainText(
    "Warning Events access denied"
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
