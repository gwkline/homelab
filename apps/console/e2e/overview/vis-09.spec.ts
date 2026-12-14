import { expect } from "playwright/test";

import { decodeCpuTrend } from "../parity/decode.ts";
import { test } from "../parity/harness.ts";

const formatPercent = (value: number): string => `${Math.round(value)}%`;

test("VIS-09 chart text describes visible values and real Machines and Overview chart data", async ({
  console,
  page,
}) => {
  let cpuReadings: readonly number[] = [];
  page.on("websocket", (socket) =>
    socket.on("framereceived", (frame) => {
      if (typeof frame.payload === "string") {
        const readings = decodeCpuTrend(frame.payload);
        if (readings !== undefined) {
          cpuReadings = readings;
        }
      }
    })
  );
  await page.goto(`${console.url}/gallery`);
  const sparkline = page.locator('section[aria-label="Sparkline"]');
  const requests = sparkline.getByRole("img", {
    name: "Requests, rising across the window: latest 9, range 2–9",
  });
  await expect(requests).toBeVisible();
  await expect(requests).toHaveAccessibleName(
    "Requests, rising across the window: latest 9, range 2–9"
  );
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
  cpuReadings = [];
  await page.goto(console.url);
  const overviewSpark = page.getByRole("img", {
    name: /CPU utilization over the last six hours/u,
  });
  await expect(overviewSpark).toBeVisible();
  await expect.poll(() => cpuReadings.length).toBeGreaterThan(0);
  const latest = cpuReadings.at(-1) ?? Number.NaN;
  const expectedName =
    `CPU utilization over the last six hours: latest ${formatPercent(latest)}, ` +
    `range ${formatPercent(Math.min(...cpuReadings))}–${formatPercent(Math.max(...cpuReadings))}`;
  await expect(overviewSpark).toHaveAccessibleName(expectedName);
  await expect(
    overviewSpark.locator("xpath=../..").locator(".history-series-heading span")
  ).toHaveText(formatPercent(latest));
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
