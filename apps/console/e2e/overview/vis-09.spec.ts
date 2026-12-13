import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("VIS-09 chart text describes visible values and real Machines and Overview chart data", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  const sparkline = page.locator('section[aria-label="Sparkline"]');
  await expect(
    sparkline.getByRole("img", { name: /Requests, rising across the window/u })
  ).toBeVisible();
  await expect(sparkline.getByText("No samples yet.")).toBeVisible();
  await expect(sparkline.getByText("Trend unavailable.")).toBeVisible();
  const area = page.getByRole("img", {
    name: /Requests by source over six hours/u,
  });
  await expect(area).toBeVisible();
  await expect(area).toHaveAccessibleName(
    /Search: now 20, range 12–52; Embeddings: now 22, range 8–50; Other: now 6, range 4–14; total now 48/u
  );

  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const overviewSpark = page.getByRole("img", {
    name: /CPU usage over the last six hours/u,
  });
  await expect(overviewSpark).toBeVisible();
  await expect(overviewSpark).toHaveAttribute("aria-label", /CPU usage/u);
  await expect(overviewSpark.locator("xpath=..")).toContainText("%");
  await page.goto(`${console.url}/machines/server`);
  const cpu = page.locator(
    'section[aria-label^="CPU in use, percent of capacity"]'
  );
  const memory = page.locator(
    'section[aria-label^="Memory in use, percent of capacity"]'
  );
  await expect(cpu).toBeVisible();
  await expect(cpu.locator(".machine-chart-current")).toContainText("%");
  await expect(cpu.getByRole("img")).toHaveAttribute(
    "aria-label",
    /CPU: latest \d+%, range \d+%–\d+%/u
  );
  await expect(memory).toBeVisible();
  await expect(memory.locator(".machine-chart-current")).toContainText("%");
  await expect(memory.getByRole("img")).toHaveAttribute(
    "aria-label",
    /Memory: latest \d+%, range \d+%–\d+%/u
  );
});
