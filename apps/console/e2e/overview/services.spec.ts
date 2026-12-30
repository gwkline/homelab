import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { AxeBuilder as PlaywrightAxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("service inventory is namespace-aware, searchable, sortable and scoped to observed pods", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/services`);
  await expect(page.getByRole("heading", { name: "Network" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Services" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: /Addresses|Ports/u })
  ).toHaveCount(0);

  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("1 of 1 ready");
  await expect(
    page.getByRole("row", { name: /panel-headless/u })
  ).toContainText("No matching instances");
  await expect(
    page.getByRole("row", { name: /external-alias/u })
  ).toContainText("External alias");
  await page.getByRole("button", { name: "Sort by namespace" }).focus();
  await expect(
    page.getByRole("button", { name: "Sort by namespace" })
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=namespace/u);
  await page.getByText("Filter", { exact: true }).click();
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("agents");
  await expect(page).toHaveURL(/namespace=agents/u);
  await page.getByRole("textbox", { name: "Search services" }).fill("headless");
  await expect(page).toHaveURL(/filter=headless/u);
  await expect(
    page.getByRole("row", { name: /panel-headless/u })
  ).toBeVisible();
  await expect(page.getByRole("row", { name: /external-alias/u })).toHaveCount(
    0
  );

  await page.goto(`${console.url}/services/agents/panel`);
  await expect(page.getByRole("heading", { name: "panel" })).toBeVisible();
  const facts = page.locator(".service-facts").first();
  await expect(facts).toContainText("10.96.0.20");
  await expect(facts).toContainText("80/TCP → 8080");
  await expect(
    page.getByRole("heading", { name: "Matching instances" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "agents/panel" })
  ).toHaveAttribute("href", "/pods/agents/panel");
  await expect(page.getByText(/doesn’t confirm connectivity/u)).toBeVisible();

  await page.goto(`${console.url}/services/agents/panel-headless`);
  await expect(page.getByText("Headless · no cluster IP")).toBeVisible();
  await expect(
    page.getByText("No instances in this namespace match the service.")
  ).toBeVisible();
  await expect(page.getByText("No ports declared")).toBeVisible();

  await page.goto(`${console.url}/services/sandbox/external-alias`);
  await expect(page.getByText("fixture.internal")).toBeVisible();
  await expect(
    page.getByText("This service doesn’t select instances directly.")
  ).toBeVisible();
});

test("Ingress routes map back to exact namespace Services and declared ports", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/services`);
  const map = page.getByRole("region", { name: "Incoming routes" });
  const routeTo = (address: RegExp) => map.getByRole("list", { name: address });
  const api = routeTo(/panel\.example\.test\/api/u);
  const metrics = routeTo(/\/metrics/u);
  const badPort = routeTo(/bad-port/u);
  const unmapped = routeTo(/unmapped\.example\.test/u);
  const sandbox = routeTo(/sandbox\.example\.test/u);
  await expect(map.getByRole("list", { name: /^Route /u })).toHaveCount(5);
  await expect(map.getByRole("button")).toHaveCount(0);
  await expect(api).toContainText("web · 80/TCP → 8080");
  await expect(api).toContainText("1 of 1 ready");
  await expect(
    api.getByRole("link", { exact: true, name: "panel" })
  ).toHaveAttribute("href", "/pods/agents/panel");
  await expect(map.getByText("Ingress agents/panel-front-door")).toBeVisible();
  await expect(metrics).toContainText("metrics · 9090/TCP → 9090");
  await expect(badPort).toContainText("Port mismatch");
  await expect(badPort).toContainText("Service does not declare port 8080");
  await expect(unmapped).toContainText("No matching service");
  await expect(unmapped).toContainText("agents/missing-backend");
  await expect(unmapped).toContainText("Instances not evaluated");
  await expect(sandbox).toContainText("sandbox/panel");
  await expect(sandbox).toContainText("1 of 1 ready");
  const search = page.getByRole("textbox", { name: "Search services" });
  await search.fill("/metrics");
  await expect(map.getByRole("list", { name: /^Route /u })).toHaveCount(1);
  await expect(metrics).toContainText("agents/panel");
  await expect(
    page.getByRole("table", { name: "Services" }).getByRole("row")
  ).toHaveCount(2);
  await search.fill("panel.example.test");
  await expect(map.getByRole("list", { name: /^Route /u })).toHaveCount(3);
  await expect(
    map.getByRole("link", { name: "agents/panel" }).first()
  ).toHaveAttribute("href", "/services/agents/panel");

  await page.goto(`${console.url}/services/agents/panel`);
  const inbound = page.getByRole("region", { name: "Incoming routes" });
  await expect(inbound.getByText(/panel.example.test\/api/u)).toBeVisible();
  await expect(inbound.getByText(/web · 80\/TCP → 8080/u)).toBeVisible();
  await expect(
    inbound.getByText(/Unmapped: Service does not declare port 8080/u)
  ).toBeVisible();
  await expect(inbound).toContainText("2 of 3 routes map to declared ports");
  await expect(inbound.getByRole("listitem").first()).toContainText(
    "/bad-port"
  );
  await expect(page.getByText("1 of 1 container ready")).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "server" })
  ).toHaveAttribute("href", "/machines/server");
  await inbound.getByRole("link", { name: /bad-port/u }).click();
  await expect(badPort).toHaveAttribute("aria-current", "true");
  await expect(api).toHaveAttribute("aria-current", "false");
  await expect(badPort).toContainText("Service does not declare port 8080");
  await expect(badPort).toContainText("agents/panel");
  await page.goBack();
  await expect(inbound).toContainText("2 of 3 routes");

  await page.goto(`${console.url}/services/sandbox/panel`);
  await expect(
    page
      .getByRole("region", { name: "Incoming routes" })
      .getByText(/sandbox.example.test/u)
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Incoming routes" })
      .getByText(/panel.example.test/u)
  ).toHaveCount(0);

  // The route-to-Service link is keyboard reachable, and the routing detail stays usable at mobile and desktop sizes in both themes.
  await page.goto(`${console.url}/services`);
  const routeLink = page
    .getByRole("region", { name: "Incoming routes" })
    .getByRole("link", { name: "agents/panel" })
    .first();
  await routeLink.focus();
  await expect(routeLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/services\/agents\/panel$/u);
  // oxlint-disable no-await-in-loop -- screenshots and axe checks need each rendered theme/viewport.
  for (const width of [390, 980, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/services`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      const routeDetail = page.getByRole("region", { name: "Incoming routes" });
      await expect(
        routeDetail.getByRole("list", { name: /bad-port/u })
      ).toBeVisible();
      await expect(
        routeDetail.getByText("panel.example.test", { exact: true }).first()
      ).toBeVisible();

      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`service-routing-${theme}-${width}.png`),
      });
      const accessibility = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});

test("service collection has no horizontal page overflow and passes axe in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- viewport and theme changes must render sequential screenshots.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/services`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(page.getByRole("table", { name: "Services" })).toBeVisible();
      const dimensions = await page.evaluate(() => ({
        body: document.body.scrollWidth,
        viewport: innerWidth,
      }));
      expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
      const screenshot = testInfo.outputPath(`services-${theme}-${width}.png`);
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
      await page.goto(`${console.url}/services/agents/panel`);
      await expect(
        page.getByRole("heading", { name: "Matching instances" })
      ).toBeVisible();
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`service-${theme}-${width}.png`),
      });
      const detail = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(detail.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});

test("service denial stays distinct from empty and reports pod source status", async ({
  servicesDeniedConsole,
  page,
}, testInfo) => {
  await page.goto(`${servicesDeniedConsole.url}/services`);
  await expect(page.getByRole("heading", { name: "Network" })).toBeVisible();
  await expect(page.getByText(/Service access denied/u)).toBeVisible();
  const routes = page
    .getByRole("region", { name: "Incoming routes" })
    .getByRole("list", { name: /^Route /u });
  await expect(routes.filter({ hasText: "Service unknown" })).toHaveCount(5);
  await expect(routes.first()).toContainText("agents/panel");
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
  // oxlint-disable no-await-in-loop -- theme and viewport changes must render sequential screenshots.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${servicesDeniedConsole.url}/services`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      if ((await page.locator(".shell").getAttribute("data-theme")) !== theme) {
        await toggle.click();
      }
      await expect(page.getByText(/Service access denied/u)).toBeVisible();
      const screenshot = testInfo.outputPath(
        `services-denied-${theme}-${width}.png`
      );
      mkdirSync(path.dirname(screenshot), { mode: 0o700, recursive: true });
      await page.screenshot({ fullPage: true, path: screenshot });
      chmodSync(screenshot, 0o600);
      const accessibility = await new PlaywrightAxeBuilder({ page }).analyze();
      expect(accessibility.violations).toEqual([]);
    }
  }
  // oxlint-enable no-await-in-loop
});
