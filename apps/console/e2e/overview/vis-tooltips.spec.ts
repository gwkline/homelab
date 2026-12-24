import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("chart tooltips track real samples with pointer, keyboard, touch, and Escape", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const cpu = page.locator("svg.sparkline[data-sparkline-state=ok]").first();
  await expect(cpu).toBeVisible();
  const chartSize = await cpu.boundingBox();
  await cpu.focus();
  await cpu.press("ArrowRight");
  const sparkTooltip = page.locator(".sparkline-tooltip").first();
  await expect(sparkTooltip).toBeVisible();
  await expect(sparkTooltip).toContainText(
    "CPU utilization over the last six hours"
  );
  await expect(sparkTooltip).toContainText("%");
  const sizeWithReadout = await cpu.boundingBox();
  expect(sizeWithReadout?.height).toBe(chartSize?.height);
  await cpu.press("Escape");
  await expect(sparkTooltip).toBeHidden();
  const cpuBox = await cpu.boundingBox();
  expect(cpuBox).not.toBeNull();
  await cpu.dispatchEvent("pointermove", {
    clientX: (cpuBox?.x ?? 0) + (cpuBox?.width ?? 0) / 2,
    clientY: (cpuBox?.y ?? 0) + (cpuBox?.height ?? 0) / 2,
    pointerType: "touch",
  });
  await expect(sparkTooltip).toBeVisible();
  await cpu.dispatchEvent("pointerleave", { pointerType: "touch" });
  await expect(sparkTooltip).toBeVisible();
  await cpu.focus();
  await cpu.press("Escape");
  await expect(sparkTooltip).toBeHidden();

  await page.goto(`${console.url}/machines/server`);
  const machineChart = page.locator(".machine-charts .ts-frame").first();
  await expect(machineChart).toBeVisible();
  await machineChart.focus();
  await machineChart.press("ArrowRight");
  const machineTooltip = machineChart.locator(".chart-readout");
  await expect(machineTooltip).toBeVisible();
  await expect(machineTooltip).toContainText("CPU");
  await expect(machineTooltip).toContainText("%");
  await machineChart.press("Escape");
  await expect(machineTooltip).toBeHidden();

  await page.goto(`${console.url}/gallery`);
  const seriesChart = page.locator(".ts-frame").first();
  await seriesChart.hover({ position: { x: 170, y: 55 } });
  await expect(seriesChart.locator(".chart-readout")).toBeVisible();
  await seriesChart.focus();
  await seriesChart.press("ArrowRight");
  await expect(seriesChart.locator(".chart-readout")).toContainText("CPU");
  await seriesChart.press("Escape");
  await expect(seriesChart.locator(".chart-readout")).toBeHidden();

  const stacked = page.locator(".sa-frame");
  await stacked.focus();
  await stacked.press("ArrowRight");
  const stackedTooltip = stacked.locator(".sa-readout");
  await expect(stackedTooltip).toBeVisible();
  await expect(stackedTooltip).toContainText("Search");
  await expect(stackedTooltip).toContainText("Embeddings");
  await stacked.press("Escape");
  await expect(stackedTooltip).toBeHidden();

  const lineDatum = page.locator(".chart-point").first();
  await lineDatum.focus();
  await expect(lineDatum).toHaveAttribute("aria-label", /Requests/u);
  await expect(lineDatum.locator("title")).toContainText("Requests");

  await page.goto(`${console.url}/storage?namespace=database&claim=pg-primary`);
  const volumeChart = page.locator(".storage-detail .ts-frame");
  await expect(volumeChart).toBeVisible();
  await volumeChart.focus();
  await volumeChart.press("ArrowRight");
  const volumeTooltip = page.locator(".storage-detail .chart-readout");
  await expect(volumeTooltip).toBeVisible();
  await expect(volumeTooltip).toContainText("database/pg-primary");
  await expect(volumeTooltip).toContainText(/Dec \d{1,2},/u);
  await volumeChart.press("Escape");
  await expect(volumeTooltip).toBeHidden();
  await expect(volumeChart).toBeVisible();
  await volumeChart.press("Escape");
  await expect(volumeChart).toBeHidden();
});

test("Overview shows sample times and lets Tab leave inspected charts", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const charts = page.locator(".history-series svg.sparkline");
  const cpu = charts.first();
  const guides = page.locator(".sparkline-guide");
  const guide = guides.first();
  await expect(
    page
      .locator(".history-caption")
      .filter({ hasText: /Last sample.+\d+:\d+:\d+/u })
  ).toHaveCount(2);
  await cpu.focus();
  await cpu.press("Home");
  await expect(guides).toHaveCount(2);
  await expect(page.locator(".history-peak")).toHaveCount(2);
  await expect(
    page.locator('.sparkline-tooltip[aria-live="polite"]')
  ).toHaveCount(1);
  const tips = await page.locator(".sparkline-tooltip").allTextContents();
  const times = tips.map((tip) => tip.split(": ").at(-1)?.split(" · ")[0]);
  expect(times).toHaveLength(2);
  expect(times[0]).toMatch(/\d+:\d+/u);
  expect(times[1]).toBe(times[0]);
  await expect(guide).toBeVisible();
  const start = await guide.boundingBox();
  await cpu.press("End");
  await expect
    .poll(async () => {
      const box = await guide.boundingBox();
      return box?.x;
    })
    .toBeGreaterThan(start?.x ?? 0);
  const tip = await page.locator(".sparkline-tooltip").first().boundingBox();
  const busiest = await page.locator(".history-busiest").first().boundingBox();
  expect((tip?.y ?? 0) + (tip?.height ?? 0)).toBeLessThanOrEqual(
    busiest?.y ?? 0
  );
  await page.keyboard.press("Tab");
  await expect(
    page
      .locator(".history-card")
      .getByRole("link", { name: /^Busiest now/u })
      .first()
  ).toBeFocused();
  await expect(guide).toHaveCount(0);
});

test.describe("Touch inspection", () => {
  test.use({ hasTouch: true, viewport: { height: 844, width: 390 } });
  test("a single tap selects a sample without dragging", async ({
    console,
    page,
  }) => {
    await page.goto(console.url);
    await page.locator(".history-series .sparkline").first().tap();
    await expect(page.locator(".sparkline-tooltip")).toHaveCount(2);
    await page.goto(`${console.url}/machines/server`);
    const chart = page.locator(".machine-charts .ts-frame").first();
    await chart.locator(".ts-chart").tap({ position: { x: 64, y: 45 } });
    await expect(chart.locator(".chart-readout")).toBeVisible();
  });
});

test("Stacked charts use the visible plot position after scrolling", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/gallery`);
  const frame = page.locator(".sa-frame");
  await frame.scrollIntoViewIfNeeded();
  await frame.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  const plot = frame.locator(".sa-chart");
  const bounds = await plot.evaluate((node) => {
    const { height, width, x, y } = node.getBoundingClientRect();
    return { height, width, x, y };
  });
  expect(bounds.x).toBeLessThan(0);
  await page.mouse.move(
    bounds.x + bounds.width - 4,
    bounds.y + bounds.height / 2
  );
  await expect(frame.locator(".sa-crosshair")).toHaveAttribute("x1", "640");
});

test("line and stacked charts jump to sample boundaries and release focus", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/gallery`);
  // oxlint-disable no-await-in-loop -- keyboard focus moves through the gallery in order.
  for (const selector of [".ts-frame", ".sa-frame"]) {
    const chart = page.locator(selector).first();
    const tooltip = chart.locator(".chart-readout, .sa-readout");
    await chart.focus();
    await chart.press("Home");
    await expect(tooltip).toBeVisible();
    const first = await tooltip.textContent();
    await chart.press("End");
    await expect(tooltip).not.toHaveText(first);
    await chart.press("Home");
    await expect(tooltip).toHaveText(first);
    await chart.press("Tab");
    await expect(chart).not.toBeFocused();
    await expect(tooltip).toBeHidden();
  }
});
