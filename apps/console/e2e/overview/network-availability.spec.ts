import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Ingress denial stays separate from observed Services", async ({
  ingressesDeniedConsole,
  page,
}) => {
  await page.goto(`${ingressesDeniedConsole.url}/services`);
  await expect(page.getByRole("heading", { name: "Network" })).toBeVisible();
  await expect(
    page.getByText("Ingress access denied; route mapping is unavailable.")
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toBeVisible();
  await page.goto(`${ingressesDeniedConsole.url}/services/agents/panel`);
  await expect(page.getByText(/Select a path to trace/u)).toHaveCount(0);
  await expect(
    page.getByText("Ingress access denied; inbound routes are unknown.")
  ).toBeVisible();
});

test("stale route data and long hostnames stay readable on phones", async ({
  console,
  page,
}) => {
  const host = `${"l".repeat(60)}.${"a".repeat(60)}.test`;
  await page.setViewportSize({ height: 850, width: 320 });
  await page.routeWebSocket("**/rpc/services", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) => {
      socket.send(
        typeof frame === "string"
          ? frame
              .replaceAll("panel.example.test", host)
              .replaceAll(
                '"ingressesStatus":"live"',
                '"ingressesStatus":"reconnecting"'
              )
          : frame
      );
    });
  });
  await page.goto(`${console.url}/services`);
  await expect(page.getByText(host, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/stale or reconnecting/u)).toBeVisible();
  expect(
    await page
      .locator(".network-routes")
      .evaluate((node) => node.scrollWidth <= node.clientWidth)
  ).toBe(true);
  await page.goto(`${console.url}/services?review=needed&filter=%2Fmetrics`);
  await expect(page.getByText(/Route checks are incomplete/u)).toBeVisible();
  await expect(page.getByRole("button", { name: /Needs review/u })).toHaveText(
    "Needs review"
  );
  await page.goto(`${console.url}/services/agents/panel`);
  await expect(page.locator(".service-routing")).toContainText(
    "stale or reconnecting"
  );
  await expect(page.locator(".service-port-summary")).toHaveCount(0);
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(320);
});

test("Network flags unready instances without hiding a port mismatch", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/services", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll('"readyContainers":1', '"readyContainers":0')
          : frame
      )
    );
  });
  await page.goto(`${console.url}/services`);
  const routes = page.getByRole("region", { name: "Incoming routes" });
  await expect(
    routes.getByRole("button", {
      name: /panel.example.test.*\/api.*No ready instances/u,
    })
  ).toBeVisible();
  await expect(
    routes.getByRole("button", { name: /bad-port.*Port mismatch/u })
  ).toBeVisible();
  await expect(
    routes.getByRole("list", { name: "Configured route" })
  ).toContainText("No ready instances");
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("No ready instances");
});

test("route review follows search and restores the previous trace", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 900, width: 390 });
  await page.goto(`${console.url}/services`);
  const map = page.getByRole("region", { name: "Incoming routes" });
  const entries = map.locator(".route-entry > button");
  const review = map.getByRole("button", { name: /Needs review/u });
  const metrics = map.getByRole("button", { name: /\/metrics/u });
  await expect(entries).toHaveCount(5);
  await expect(review).toContainText("2");
  await metrics.click();
  await expect(metrics).toHaveAttribute("aria-expanded", "true");
  await map.getByRole("button", { name: /All routes/u }).click();
  await expect(metrics).toHaveAttribute("aria-expanded", "true");
  await review.press("Enter");
  await expect(page).toHaveURL(/review=needed/u);
  await expect(page).not.toHaveURL(/selected=/u);
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("/bad-port");
  await expect(entries.first()).toHaveAttribute("aria-expanded", "true");
  await map.screenshot({ path: testInfo.outputPath("review-phone.png") });
  await page.goBack();
  await expect(metrics).toHaveAttribute("aria-expanded", "true");
  await page.goForward();
  await page.reload();
  await expect(review).toHaveAttribute("aria-pressed", "true");
  const search = page.getByRole("textbox", { name: "Search services" });
  await search.fill("panel.example.test");
  await expect(entries).toHaveCount(1);
  await search.fill("/metrics");
  await expect(map).toContainText("No matching routes need review.");
  await map.getByRole("button", { name: /All routes/u }).click();
  await expect(page).not.toHaveURL(/review=needed/u);
  await expect(metrics).toHaveAttribute("aria-expanded", "true");
});
