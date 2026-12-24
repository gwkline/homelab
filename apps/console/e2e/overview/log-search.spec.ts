import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Activity includes live logs and combines fixture filters on submit", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.getByRole("link", { exact: true, name: "Activity" }).click();
  await page.getByRole("link", { exact: true, name: "Live logs" }).click();
  await expect(page).toHaveURL(`${console.url}/logs`);
  await expect(page.getByRole("heading", { name: "Live logs" })).toBeVisible();

  const text = page.getByLabel("Log text");
  const namespace = page.getByRole("combobox", { name: "Namespace" });
  const service = page.getByLabel("Service", { exact: true });
  const entries = page
    .getByRole("list", { name: "Log entries" })
    .getByRole("listitem");
  await text.fill("timed out");
  await expect(entries).toHaveCount(0);
  await text.press("Enter");
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toContainText("knowledge-retrieval");
  await expect(entries.nth(1)).toContainText("factory-runner");

  await namespace.selectOption("agents");
  await service.fill("knowledge-retrieval");
  await expect(entries).toHaveCount(2);
  await page
    .getByRole("form", { name: "Log search" })
    .getByRole("button", { exact: true, name: "Search" })
    .click();
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText(
    "WARN query timed out; retrying in 2s"
  );
  await expect(page).toHaveURL(`${console.url}/logs`);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "timed out"
  );

  await namespace.selectOption("sandbox");
  await text.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: "No matching logs" })
  ).toBeVisible();
  await expect(entries).toHaveCount(0);
});

test("Ctrl+K opens Logs; the search remains usable on a phone", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  await page.keyboard.press("Control+k");
  const commands = page.getByRole("combobox", { name: "Search commands" });
  await commands.fill("loki");
  await expect(
    page.getByRole("option", { exact: true, name: "Activity: Live logs" })
  ).toBeVisible();
  await commands.press("Enter");
  await expect(page).toHaveURL(`${console.url}/logs`);
  await page.setViewportSize({ height: 850, width: 390 });
  await page
    .getByRole("form", { name: "Log search" })
    .getByRole("button", { exact: true, name: "Search" })
    .click();
  await expect(
    page.getByRole("list", { name: "Log entries" }).getByRole("listitem")
  ).toHaveCount(4);
  expect(
    await page
      .locator(".log-search")
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
});

test("the live log feed refreshes and can be paused", async ({
  console,
  page,
}) => {
  await page.clock.install();
  const requests: unknown[] = [];
  await page.routeWebSocket("**/rpc/logs", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (typeof frame === "string" && frame.includes("SearchLogs")) {
        requests.push(frame);
      }
      server.send(frame);
    });
  });
  await page.goto(`${console.url}/logs`);
  await page.getByRole("button", { name: "Start live feed" }).click();
  const entries = page
    .getByRole("list", { name: "Log entries" })
    .getByRole("listitem");
  await expect(entries).toHaveCount(4);
  expect(requests).toHaveLength(1);
  await expect.poll(() => requests.length, { timeout: 12_000 }).toBe(2);
  await page.getByRole("button", { name: "Pause live feed" }).click();
  await expect.poll(() => requests.length).toBe(3);
  await expect(entries).toHaveCount(4);
  const pausedAt = requests.length;
  await page.clock.runFor(11_000);
  expect(requests).toHaveLength(pausedAt);
});

test("an unavailable log feed leaves Events accessible", async ({
  console,
  page,
}, testInfo) => {
  await page.routeWebSocket("**/rpc/logs", (socket) => socket.close());
  await page.goto(`${console.url}/logs`);
  await page.getByRole("button", { name: "Start live feed" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Logs are unavailable" })
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("chat-log-error.png") });
  await page
    .getByRole("navigation", { name: "Activity views" })
    .getByRole("link", { name: "Events" })
    .click();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
});
