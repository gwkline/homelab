import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("machine capacity and history stay readable across sizes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- the same browser captures each theme and size in sequence.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"]) {
      await page.goto(`${console.url}/machines`);
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(
        page.getByRole("link", { exact: true, name: "agent-3" })
      ).toBeVisible();
      await expect(
        page.getByRole("meter", { name: /cpu usage of server/iu })
      ).toBeVisible();
      await expect(
        page.getByRole("meter", { name: /memory usage of server/iu })
      ).toBeVisible();
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`machines-${theme}-${width}.png`),
      });
      const listReport = await new AxeBuilder({ page }).analyze();
      expect(listReport.violations).toEqual([]);
      await page.getByRole("link", { exact: true, name: "server" }).click();
      await expect(
        page.getByRole("region", { name: "Conditions for server" })
      ).toBeVisible();
      await expect(page.getByText("Memory OK", { exact: true })).toBeVisible();
      await expect(
        page.getByText("MemoryPressure False", { exact: true })
      ).toBeHidden();
      await expect(page.getByText("Kubelet", { exact: true })).toBeHidden();
      const charts = page.locator(".machine-charts .ts-frame");
      await expect(charts.first()).toBeVisible();
      const ranges = await charts.evaluateAll((nodes) =>
        nodes.map((node) =>
          node.getAttribute("aria-label")?.split("Window ").at(-1)
        )
      );
      const notes = page.locator(".machine-history-note");
      await expect(notes).toHaveCount(3);
      await expect(notes.first()).toContainText(/Last sample .+Peak \d+%/u);
      await expect(page.locator(".machine-history-delay")).toHaveCount(0);
      expect(ranges.length).toBe(3);
      expect(new Set(ranges).size).toBe(1);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`machine-${theme}-${width}.png`),
      });
      const checks = page.getByRole("region", {
        name: "Conditions for server",
      });
      await checks.screenshot({
        path: testInfo.outputPath(`health-${theme}-${width}.png`),
      });
      await page.getByText("Check details", { exact: true }).press("Enter");
      await expect(
        page.getByText("MemoryPressure False", { exact: true })
      ).toBeVisible();
      await page.getByText("Technical details", { exact: true }).click();
      await expect(page.getByText("Kubelet", { exact: true })).toBeVisible();
      const detailReport = await new AxeBuilder({ page }).analyze();
      expect(detailReport.violations).toEqual([]);
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(width);
    }
  }
  // oxlint-enable no-await-in-loop
});

test("long machine names and paused scheduling fit a small phone", async ({
  console,
  page,
}) => {
  const name = `node-${"a".repeat(58)}`;
  await page.setViewportSize({ height: 880, width: 320 });
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame
              .replaceAll("agent-1", name)
              .replaceAll('"cordoned":false', '"cordoned":true')
          : frame
      )
    );
  });
  await page.goto(`${console.url}/machines`);
  const card = page.locator(".data-table-card").filter({ hasText: name });
  await expect(card).toContainText("scheduling paused");
  await card.locator("summary").click();
  await expect(card.getByText("Address", { exact: true })).toBeVisible();
  expect(
    await card.evaluate((node) => node.scrollWidth <= node.clientWidth)
  ).toBe(true);
});

test("inspect the same instant across machine charts and open its storage map", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/machines/server`);
  const cpu = page.locator(".machine-charts .ts-frame").first();
  await cpu.focus();
  await cpu.press("ArrowRight");
  const readouts = page.locator(".machine-charts .chart-readout");
  await expect(readouts).toHaveCount(3);
  await expect(readouts).toHaveText([/CPU/u, /Memory/u, /Fullest volume/u]);
  const labels = await readouts.allTextContents();
  expect(new Set(labels.map((text) => text.split(" — ")[0])).size).toBe(1);
  await expect(
    page.locator('.machine-charts .chart-readout[aria-live="polite"]')
  ).toHaveCount(1);
  await cpu.press("Escape");
  await expect(readouts).toHaveCount(0);
  await page.getByRole("button", { exact: true, name: "6h" }).click();
  await page.getByRole("link", { name: "Explore volumes" }).click();
  await expect(page).toHaveURL(/\/storage\?/u);
  const map = page.getByRole("region", { name: "Space by app volume" });
  await expect(map.getByRole("link", { name: /console-data/u })).toBeVisible();
  await expect(map.getByRole("link", { name: /cache-data/u })).toHaveCount(0);
  const search = new URL(page.url()).searchParams;
  expect(search.get("node")).toBe("server");
  expect(search.get("range")).toBe("6h");
});
