import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const copy = {
  backupFailed: false,
  drillFailed: false,
  outcomes: [true, true, true, true, true, true, true],
  overdue: false,
  point: 1_797_000_000,
  retest: false,
  tested: 1_796_000_000,
};
for (const width of [320, 390, 1280, 1920]) {
  for (const theme of ["dark", "light"]) {
    for (const failed of [false, true]) {
      test(`Recovery ${failed ? "failure" : "current"} in ${theme} at ${width}`, async ({
        console,
        page,
      }, info) => {
        const offsite = failed
          ? {
              ...copy,
              backupFailed: true,
              outcomes: [true, false, true, true, false],
              tested: null,
            }
          : copy;
        const recovery = { local: copy, offsite, state: "reported" };
        await page.setViewportSize({ height: 900, width });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.route("**/api/photos/capacity", (route) =>
          route.fulfill({ json: { recovery, state: "unknown" } })
        );
        await page.goto(console.url);
        const shell = page.locator(".shell");
        if ((await shell.getAttribute("data-theme")) !== theme) {
          await page.getByRole("button", { name: /theme/iu }).click();
        }
        await expect(shell).toHaveAttribute("data-theme", theme);
        const panel = page.getByRole("region", { name: "Photos recovery" });
        await expect(panel).toContainText("Restore passed");
        await expect(panel.getByRole("img")).toHaveCount(2);
        if (failed) {
          await expect(
            page.locator(".overview-section-stack > :first-child")
          ).toContainText("Backup failed");
          await expect(panel).toContainText("Restore untested");
          await expect(
            panel.getByRole("img", { name: /Failed$/u })
          ).toHaveCount(1);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width);
        await panel.screenshot({
          path: info.outputPath(`${theme}-${width}-${String(failed)}.png`),
        });
      });
    }
  }
}
