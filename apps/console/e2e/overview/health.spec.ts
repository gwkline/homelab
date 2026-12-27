import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

for (const width of [320, 390, 1280, 1920]) {
  for (const theme of ["light", "dark"]) {
    test(`Overview orders exceptions before capacity in ${theme} at ${width}`, async ({
      console,
      page,
    }, info) => {
      await page.setViewportSize({ height: 950, width });
      await page.goto(console.url);
      const shell = page.locator(".shell");
      if ((await shell.getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(shell).toHaveAttribute("data-theme", theme);
      const attention = page.locator(".overview-attention");
      await expect(
        attention.getByRole("link", { name: /reindex-failed/u })
      ).toHaveAttribute("href", /jobs\/sandbox\/Job\/reindex-failed/u);
      await expect(
        attention.getByRole("link", { name: /agent-3/u })
      ).toHaveAttribute("href", /machines\/agent-3/u);
      await expect(
        attention.getByRole("link", { name: /knowledge-ingest/u })
      ).toHaveAttribute("href", /Deployment\/knowledge-ingest/u);
      await expect(page.locator(".history-grid svg")).toHaveCount(2);
      await expect(
        page.locator(".overview-section-stack > :first-child")
      ).toHaveClass("overview-attention");
      const failed = attention.getByRole("link", {
        name: /reindex-failed.*Latest run failed.*Retry limit reached/u,
      });
      await expect(
        attention.getByRole("link", { name: /knowledge-ingest/u })
      ).toContainText("1 instance unavailable");
      await expect(
        attention.getByRole("heading", { name: "Awaiting updates (2)" })
      ).toBeVisible();
      await expect(failed).toHaveAttribute("data-unknown", "false");
      await expect(
        attention.getByRole("link", { name: /agent-3/u })
      ).toHaveAttribute("data-unknown", "true");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: info.outputPath(`${theme}-${width}-overview.png`),
      });
      await page.locator(".history-card").screenshot({
        path: info.outputPath(`${theme}-${width}-trends.png`),
      });
      const report = await new AxeBuilder({ page }).analyze();
      expect(report.violations).toEqual([]);
    });
  }
}
test("a denied jobs feed preserves independent machine findings", async ({
  jobsDeniedConsole,
  page,
}) => {
  await page.goto(jobsDeniedConsole.url);
  const attention = page.locator(".overview-attention");
  await expect(attention).toContainText(
    /Updates unavailable for .*automations/u
  );
  await expect(attention.getByRole("link", { name: /agent-3/u })).toBeVisible();
  await expect(attention).not.toContainText("No problems");
});
