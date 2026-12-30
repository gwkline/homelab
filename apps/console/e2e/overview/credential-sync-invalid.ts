import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import { sync, synthetic } from "./credential-sync-frames.ts";

export const invalidFrameJourneys = () => {
  for (const [name, frame] of [
    ["stale", sync({ lastUpdatedAt: "2020-01-01T00:00:00.000Z" })],
    ["undated", sync({ lastUpdatedAt: null })],
    ["negative", { ...sync({ failing: -1, unknown: -1 }), reasons: [] }],
  ] as const) {
    test(`a ${name} live frame is not an all-clear`, async ({
      console,
      page,
    }, testInfo) => {
      test.setTimeout(90_000);
      const watch = await synthetic(page, sync({ failing: 3 }));
      const allClear = page.getByText(
        "No credential sync failures at the last check."
      );
      const incident = page.getByRole("region", {
        name: "Credential sync failing",
      });

      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(incident).toBeVisible();
      watch(frame);
      await expect(
        name === "stale"
          ? page.getByText(/^Credential sync updates paused/u)
          : incident.getByText("Last known counts, not current.")
      ).toBeVisible({ timeout: 20_000 });
      await expect(allClear).toHaveCount(0);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`issues-${name}.png`),
      });
      watch(sync());
      await watch.drop();
      watch.restore();
      await expect(allClear).toBeVisible({ timeout: 40_000 });

      await page.goto(console.url);
      const source = page
        .getByRole("listitem", { includeHidden: true })
        .filter({ hasText: "Credential sync" });
      await expect(source).toContainText("Live");
      watch(frame);
      await expect(source).not.toContainText("Live", { timeout: 20_000 });
    });
  }
};
