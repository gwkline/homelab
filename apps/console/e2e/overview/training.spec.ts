import { AxeBuilder } from "@axe-core/playwright";
import type { WebSocketRoute } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import {
  withConsole,
  withMalformedReconciliation,
  withTrainingRelease,
} from "./training-harness.ts";
import { trainingRecoveryJourneys } from "./training-recovery.ts";

const operator = { "tailscale-user-login": "fixture@example.test" };
const viewer = { "tailscale-user-login": "viewer@example.test" };

test("an operator labels, classifies and drafts from Training", async ({
  console,
  page,
}, testInfo) => {
  test.skip(aggregateMode, "Uses the original Training fixture");
  await page.setExtraHTTPHeaders(operator);
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/training`);
  await expect(page.getByRole("table", { name: "Model runs" })).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Eval scorecard" })
  ).toContainText("better");

  await page.getByRole("button", { name: "Review “Thursday dinner”" }).click();
  await expect(
    page.getByRole("heading", { name: "Classify an email" })
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Prediction: Respond" })
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Correct label" })
    .selectOption("archive");
  await page.getByRole("button", { name: "Flag misclassification" }).click();
  await expect(
    page.getByText("Example saved for the next training run.")
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review “Thursday dinner”" })
  ).toHaveCount(0);

  await page.getByRole("combobox", { name: "Voice" }).selectOption("compare");
  await page
    .getByRole("textbox", { name: "Writing prompt" })
    .fill("Can you make it to dinner?");
  await page.getByRole("button", { name: "Compare voices" }).click();
  await expect(
    page.getByText("Sounds great, I’ll see you there!")
  ).toBeVisible();
  await expect(
    page.getByText("I think I can make it. See you then!")
  ).toBeVisible();
  const accessibility = await new AxeBuilder({ page })
    .include("#main")
    .analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("training-feedback.png"),
  });
});

test("an operator confirms promotion and rollback", async ({
  console,
  page,
}) => {
  test.skip(aggregateMode, "Uses the original Training fixture");
  await page.setExtraHTTPHeaders(operator);
  await page.goto(`${console.url}/training`);
  await page.getByRole("button", { name: "Promote fixture-v5" }).click();
  await page.getByRole("button", { exact: true, name: "Promote" }).click();
  await expect(page.getByText("Release change applied.")).toBeVisible();
  await expect(
    page.getByText("Email classifier is serving fixture-v5.")
  ).toBeVisible();
  await page.getByRole("button", { name: "Roll back to fixture-v4" }).click();
  await page.getByRole("button", { exact: true, name: "Roll back" }).click();
  await expect(
    page.getByText("Email classifier is serving fixture-v4.")
  ).toBeVisible();
});

test("a viewer sees Training without release or feedback controls", async ({
  console,
  page,
}) => {
  test.skip(aggregateMode, "Uses the original Training fixture");
  await page.setExtraHTTPHeaders(viewer);
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/training`);
  await expect(
    page.getByText("Only Console operators can promote or roll back.")
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Promote/u })).toHaveCount(0);
  await page.getByRole("button", { name: "Review “Hold available”" }).click();
  await expect(
    page.getByText("Only Console operators can flag misclassifications.")
  ).toBeVisible();
  expect(
    await page.locator("body").evaluate((body) => body.scrollWidth)
  ).toBeLessThanOrEqual(390);
});

// slop: Playwright selects the synthetic production composition at the test entry.
const aggregateMode = process.env.CONSOLE_TRAINING_ENABLED === "true";

const phone = { height: 844, width: 390 };
const desktop = { height: 900, width: 1440 };

trainingRecoveryJourneys(aggregateMode, operator, [phone, desktop]);

for (const viewport of [phone, desktop]) {
  test(`a warm Training disconnect marks release data stale at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    test.skip(aggregateMode, "Uses the original Training fixture");
    await withConsole(async (console) => {
      await page.setViewportSize(viewport);
      await page.setExtraHTTPHeaders(operator);
      await page.clock.install();
      let connection: WebSocketRoute | undefined;
      let disconnected = false;
      await page.routeWebSocket("**/rpc/models", (socket) => {
        if (disconnected) {
          void socket.close({ code: 1011 });
        } else {
          connection = socket;
          socket.connectToServer();
        }
      });
      await page.goto(`${console.url}/training`);
      await page.getByRole("button", { name: "Promote fixture-v5" }).click();
      await page.getByRole("button", { exact: true, name: "Promote" }).click();
      const serving = page.getByText("Email classifier is serving fixture-v5.");
      const rollBack = page.getByRole("button", {
        name: "Roll back to fixture-v4",
      });
      await expect(serving).toBeVisible();
      await expect(rollBack).toBeEnabled();
      await expect(
        page.getByRole("button", { name: "Promote fixture-v4" })
      ).toBeEnabled();
      await rollBack.click();
      const confirm = page.getByRole("button", {
        exact: true,
        name: "Roll back",
      });
      await expect(confirm).toBeEnabled();

      disconnected = true;
      await connection?.close({ code: 1011 });
      await page.clock.fastForward(31_000);
      await expect(
        page.getByText("Training data is unavailable.")
      ).toBeVisible();
      await expect(confirm).toBeDisabled();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(serving).toHaveCount(0);
      await expect(
        page.getByText(
          "Last known serving version: fixture-v5 (stale — connection lost)."
        )
      ).toBeVisible();
      await expect(
        page.getByRole("rowheader", { name: "fixture-v5 (last known)" })
      ).toBeVisible();
      await expect(rollBack).toBeDisabled();
      await expect(
        page.getByRole("button", { name: /^Promote/u })
      ).toBeDisabled();
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(viewport.width);
      await page
        .getByRole("region", { name: "Release" })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("training-stale.png"),
      });
    });
  });
}

test("aggregate outcomes show a matched window without invented loss", async ({
  console,
  page,
}, testInfo) => {
  test.skip(!aggregateMode, "Requires a seeded synthetic Training database");
  await page.setExtraHTTPHeaders(operator);
  const capture = async (width: number, height: number, name: string) => {
    await page.setViewportSize({ height, width });
    await page.goto(`${console.url}/training`);
    await expect(
      page.getByRole("table", { name: "Current vs candidate" })
    ).toBeVisible();
    await expect(
      page.getByText("Manual corrections consumed: 2")
    ).toBeVisible();
    await expect(
      page.getByText("No training loss was reported for reconciliation.")
    ).toBeVisible();
    await expect(
      page.getByText("Release controller is not configured.")
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Promote/u })).toHaveCount(
      0
    );
    expect(
      await page.locator("body").evaluate((body) => body.scrollWidth)
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath(`training-${name}.png`),
    });
  };
  await capture(1280, 900, "desktop");
  await capture(390, 844, "mobile");
});

test("aggregate outcomes show a matched window: release survives unverified readiness and malformed evidence", async ({
  page,
}, testInfo) => {
  test.skip(!aggregateMode, "Requires a seeded synthetic Training database");
  await withTrainingRelease(async (console, control) => {
    await page.setExtraHTTPHeaders(operator);
    await page.goto(`${console.url}/training`);
    await page.getByRole("button", { name: "Promote mock-v2" }).click();
    await page.getByRole("button", { exact: true, name: "Promote" }).click();
    const liveClaim = page.getByText("Email classifier is serving mock-v2.");
    await expect(liveClaim).toBeVisible();
    const release = page.getByRole("region", { name: "Release" });
    const rollBack = release.getByRole("button", { name: /^Roll back to /u });

    const captureRelease = async (
      viewport: typeof phone,
      state: string,
      check: () => Promise<void>
    ) => {
      await page.setViewportSize(viewport);
      await page.reload();
      await check();
      await expect(rollBack).toBeEnabled();
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(viewport.width);
      await release.scrollIntoViewIfNeeded();
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`training-${state}-${viewport.width}.png`),
      });
    };

    const checkUnverified = async () => {
      await expect(
        release.getByText(
          "The classifier did not report a healthy serving version."
        )
      ).toBeVisible();
      await expect(liveClaim).toHaveCount(0);
      await expect(
        release.getByText(
          "The serving version is unverified. Last journaled release: mock-v2."
        )
      ).toBeVisible();
    };
    await control("unhealthy");
    await captureRelease(phone, "unverified", checkUnverified);
    await captureRelease(desktop, "unverified", checkUnverified);

    await control("healthy");
    await withMalformedReconciliation(control, async () => {
      const checkMalformed = async () => {
        await expect(
          release.getByText(
            "Email reconciliation did not complete successfully."
          )
        ).toBeVisible();
      };
      await captureRelease(phone, "malformed", checkMalformed);
      await captureRelease(desktop, "malformed", checkMalformed);
      await control("unhealthy");
      await page.reload();
      await expect(
        page.getByRole("rowheader", { name: "mock-v2 (last journaled)" })
      ).toBeVisible();
    });
  });
});
