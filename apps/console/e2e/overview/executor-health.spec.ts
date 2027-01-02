import { expect } from "playwright/test";

import {
  executorFixtureDashboard,
  executorFixtureHealth,
  executorFixtureTime,
} from "../parity/executor-health-fixture.ts";
import { test } from "../parity/harness.ts";

const endpoint = "**/api/executor/integrations/health";
const path = "/personal/integrations";
const labels = [
  "Installed · no linked account observed",
  "Account linked",
  "Credentials expired or rejected",
  "Health unknown",
  "Check no longer current",
];
const failure = {
  enabled: true,
  integrations: [],
  lastSuccessfulCheckAt: null,
  state: "endpoint_failure",
};

for (const width of [390, 1440]) {
  test.describe(`Executor integration health at ${width}px`, () => {
    test.use({ viewport: { height: 960, width } });

    test("navigates from Personal and shows minimized states and the trusted reconnect link", async ({
      console,
      page,
    }, testInfo) => {
      await page.route(endpoint, (route) =>
        route.fulfill({ json: executorFixtureHealth })
      );
      await page.goto(`${console.url}/personal`);
      const main = page.locator("#main");
      await main.getByRole("link", { name: "Executor integrations" }).click();
      await expect(
        main.getByRole("heading", { name: "Executor integrations" })
      ).toBeVisible();
      await expect(main.locator("time")).toHaveAttribute(
        "datetime",
        executorFixtureTime
      );
      const rows = main.locator(
        width === 390 ? ".executor-narrow" : ".executor-wide"
      );
      await Promise.all(
        labels.map((label) =>
          expect(rows.getByText(label, { exact: true })).toBeVisible()
        )
      );
      const reconnect = rows.getByRole("link", {
        name: "Reconnect in Executor",
      });
      await expect(reconnect).toHaveAttribute(
        "href",
        `${executorFixtureDashboard}/org/personal-fixture/apps/app_fixture-expired?view=accounts`
      );
      await expect(reconnect).toHaveAttribute("target", "_blank");
      await expect(reconnect).toHaveAttribute("rel", "noopener noreferrer");
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
      await page.screenshot({
        path: testInfo.outputPath(`executor-ready-${width}.png`),
      });
    });

    test("denied visitors see no integration rows or retry", async ({
      console,
      page,
    }, testInfo) => {
      await page.route(endpoint, (route) => route.fulfill({ status: 403 }));
      await page.goto(console.url + path);
      const main = page.locator("#main");
      await expect(main.getByRole("alert")).toContainText(
        "Only the Console owner"
      );
      await expect(
        main.getByRole("link", { name: /in Executor/u })
      ).toHaveCount(0);
      await expect(main.getByRole("button", { name: "Retry" })).toHaveCount(0);
      await main.screenshot({
        path: testInfo.outputPath(`executor-denied-${width}.png`),
      });
    });

    test("waits for a slow check, reports outage, retries, and distinguishes stale data", async ({
      console,
      page,
    }, testInfo) => {
      const pending = Promise.withResolvers<boolean>();
      let calls = 0;
      await page.route(endpoint, async (route) => {
        calls += 1;
        switch (calls) {
          case 1: {
            await pending.promise;
            return route.fulfill({ json: failure });
          }
          case 2: {
            return route.abort();
          }
          case 3: {
            return route.fulfill({
              json: { ...executorFixtureHealth, state: "stale" },
            });
          }
          default: {
            return route.fulfill({ json: executorFixtureHealth });
          }
        }
      });
      await page.goto(console.url + path);
      const main = page.locator("#main");
      await expect(main.getByText("Checking Executor…")).toBeVisible();
      await expect(
        main.getByRole("button", { name: "Check now" })
      ).toBeDisabled();
      pending.resolve(true);
      const retry = main.getByRole("button", { name: "Retry" });
      await expect(main.getByRole("alert")).toContainText(
        "Executor integration health is unavailable."
      );
      await expect(main.locator("time")).toHaveCount(0);
      await main.screenshot({
        path: testInfo.outputPath(`executor-outage-${width}.png`),
      });
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => calls).toBe(2);
      await expect(main.getByRole("alert")).toContainText(
        "Executor integration health is unavailable."
      );
      await retry.click();
      await expect(main.getByRole("alert")).toContainText(
        "Showing the last successful result."
      );
      await expect(main.locator("time")).toHaveAttribute(
        "datetime",
        executorFixtureTime
      );
      await retry.click();
      await expect(
        main.getByRole("button", { name: "Check now" })
      ).toBeEnabled();
      await expect(main.getByRole("alert")).toHaveCount(0);
      await expect.poll(() => calls).toBe(4);
    });

    test("distinguishes an opt-out from an empty successful check", async ({
      console,
      page,
    }) => {
      let optedOut = true;
      await page.route(endpoint, (route) =>
        route.fulfill({
          json: optedOut
            ? { ...failure, enabled: false, state: "disabled" }
            : { ...executorFixtureHealth, integrations: [] },
        })
      );
      await page.goto(console.url + path);
      const main = page.locator("#main");
      await expect(
        main.getByText("Executor integration health is turned off.")
      ).toBeVisible();
      await expect(main.getByRole("button", { name: "Check now" })).toHaveCount(
        0
      );
      optedOut = false;
      await page.reload();
      const rows = main.locator(
        width === 390 ? ".executor-narrow" : ".executor-wide"
      );
      await expect(
        rows.getByText("No installed apps were reported by Executor.")
      ).toBeVisible();
      await expect(main.locator("time")).toHaveAttribute(
        "datetime",
        executorFixtureTime
      );
    });
  });
}
