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
  await expect(page.getByRole("heading", { name: "Networking" })).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await expect(page.getByRole("table", { name: "Services" })).toBeVisible();
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("10.96.0.20");
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toContainText("80/TCP → 8080");

  await page.getByRole("button", { name: "Sort by namespace" }).focus();
  await expect(
    page.getByRole("button", { name: "Sort by namespace" })
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/sort=namespace/u);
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
  await expect(
    page.getByRole("heading", { name: "Selector-matched pods" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "agents/panel" })
  ).toHaveAttribute("href", "/pods/agents/panel");
  await expect(
    page.getByText(/not endpoint or reachability evidence/u)
  ).toBeVisible();

  await page.goto(`${console.url}/services/agents/panel-headless`);
  await expect(page.getByText("Headless · no cluster IP")).toBeVisible();
  await expect(
    page.getByText(
      "No observed pods match this selector in the service namespace."
    )
  ).toBeVisible();
  await expect(page.getByText("No ports declared")).toBeVisible();

  await page.goto(`${console.url}/services/sandbox/external-alias`);
  await expect(page.getByText("fixture.internal")).toBeVisible();
  await expect(
    page.getByText("No selector is declared, so pod matches are not evaluated.")
  ).toBeVisible();
});

test("Ingress routes map back to exact namespace Services and declared ports", async ({
  console,
  page,
}, testInfo) => {
  await page.goto(`${console.url}/services`);
  const map = page.getByRole("region", { name: "Ingress paths" });
  await expect(
    map.getByRole("table", { name: "Declared Ingress routes" })
  ).toBeVisible();
  await expect(
    map.getByRole("columnheader", { name: "Host and path" })
  ).toBeVisible();
  await expect(
    map.getByText("panel.example.test", { exact: true }).first()
  ).toBeVisible();
  await expect(map.getByText("/api")).toBeVisible();
  await expect(
    map.getByRole("row", { name: /\/api.*web · 80\/TCP → 8080/u })
  ).toBeVisible();
  await expect(
    map.getByRole("row", { name: /\/metrics.*metrics · 9090\/TCP → 9090/u })
  ).toBeVisible();
  const mismatchRow = map.getByRole("row", { name: /\/bad-port/u });
  await expect(mismatchRow).toContainText("Port mismatch");
  const unmatchedRow = map.getByRole("row", { name: /unmapped.example.test/u });
  await expect(unmatchedRow).toContainText("No matching Service");
  const noReadyRow = map.getByRole("row", { name: /sandbox.example.test/u });
  await expect(noReadyRow).toContainText("1 ready observed");
  await mismatchRow.getByText("Port details", { exact: true }).click();
  await expect(
    map.getByText(/Service does not declare port 8080/u)
  ).toBeVisible();
  await expect(
    map.getByRole("link", { name: "agents/panel" }).first()
  ).toHaveAttribute("href", "/services/agents/panel");

  await page.goto(`${console.url}/services/agents/panel`);
  const inbound = page.getByRole("region", { name: "Inbound Ingress routes" });
  await expect(inbound.getByText(/panel.example.test\/api/u)).toBeVisible();
  await expect(
    inbound.getByText(/backend web · 80\/TCP → 8080/u)
  ).toBeVisible();
  await expect(
    inbound.getByText(/Unmapped: Service does not declare port 8080/u)
  ).toBeVisible();
  await expect(page.getByText(/1\/1 containers ready/u)).toBeVisible();
  await expect(inbound.getByText(/sandbox-panel-front-door/u)).toHaveCount(0);

  await page.goto(`${console.url}/services/sandbox/panel`);
  await expect(
    page
      .getByRole("region", { name: "Inbound Ingress routes" })
      .getByText(/sandbox.example.test/u)
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Inbound Ingress routes" })
      .getByText(/panel.example.test/u)
  ).toHaveCount(0);

  // The route-to-Service link is keyboard reachable, and the routing detail stays usable at mobile and desktop sizes in both themes.
  await page.goto(`${console.url}/services`);
  const routeLink = page
    .getByRole("region", { name: "Ingress paths" })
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
      const routeDetail = page.getByRole("region", { name: "Ingress paths" });
      await expect(
        routeDetail.getByRole("table", { name: "Declared Ingress routes" })
      ).toBeVisible();
      await expect(
        routeDetail.getByText("panel.example.test", { exact: true }).first()
      ).toBeVisible();
      await routeDetail.scrollIntoViewIfNeeded();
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

test("Ingress denial stays separate from observed Services", async ({
  ingressesDeniedConsole,
  page,
}) => {
  await page.goto(`${ingressesDeniedConsole.url}/services`);
  await expect(page.getByRole("heading", { name: "Networking" })).toBeVisible();
  await expect(
    page.getByText("Ingress access denied; route mapping is unavailable.")
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: /panel agents ClusterIP/u })
  ).toBeVisible();
  await page.goto(`${ingressesDeniedConsole.url}/services/agents/panel`);
  await expect(
    page.getByText("Ingress access denied; inbound routes are unknown.")
  ).toBeVisible();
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
    }
  }
  // oxlint-enable no-await-in-loop
});

test("service denial stays distinct from empty and reports pod source status", async ({
  servicesDeniedConsole,
  page,
}, testInfo) => {
  await page.goto(`${servicesDeniedConsole.url}/services`);
  await expect(page.getByRole("heading", { name: "Networking" })).toBeVisible();
  await expect(
    page.getByText(
      /Service access denied; check the console-reader Service list\/watch grant/u
    )
  ).toBeVisible();
  const unknownBackends = page
    .getByRole("region", { name: "Ingress paths" })
    .getByRole("row")
    .filter({ hasText: "Service unknown" });
  await expect(unknownBackends).toHaveCount(5);
  await unknownBackends.first().getByText("Backend details").click();
  await expect(
    page
      .getByText(
        /Cannot confirm Service agents\/panel while Service data is denied or stale./u
      )
      .first()
  ).toBeVisible();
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
      await expect(
        page.getByText(/Service access denied; check the console-reader/u)
      ).toBeVisible();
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
