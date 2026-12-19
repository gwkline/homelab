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
      const charts = page.locator(".machine-charts .ts-frame");
      await expect(charts.first()).toBeVisible();
      const ranges = await charts.evaluateAll((nodes) =>
        nodes.map((node) =>
          node.getAttribute("aria-label")?.split("Window ").at(-1)
        )
      );
      expect(ranges.length).toBe(3);
      expect(new Set(ranges).size).toBe(1);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`machine-${theme}-${width}.png`),
      });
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
