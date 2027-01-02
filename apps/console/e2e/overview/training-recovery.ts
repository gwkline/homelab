import type { Page } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import {
  withMalformedReconciliation,
  withMissingArtifactView,
  withPendingPromotion,
  withTrainingRelease,
} from "./training-harness.ts";

const noOverflow = async (page: Page, width: number) => {
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(width);
};

export const trainingRecoveryJourneys = (
  aggregateMode: boolean,
  operator: Record<string, string>,
  viewports: readonly { height: number; width: number }[]
) => {
  for (const viewport of viewports) {
    test(`aggregate outcomes show a matched window: first promotion recovery at ${viewport.width}px`, async ({
      page,
    }, testInfo) => {
      test.skip(
        !aggregateMode,
        "Requires a seeded synthetic Training database"
      );
      await page.setViewportSize(viewport);
      await page.setExtraHTTPHeaders(operator);
      await withTrainingRelease(async (console, control) => {
        await withPendingPromotion(control, async () => {
          await page.goto(`${console.url}/training`);
          const release = page.getByRole("region", { name: "Release" });
          const pending = release.getByText(
            "Resolve the pending release before promoting."
          );
          const rollback = release.getByRole("button", {
            name: "Roll back to mock-v1",
          });
          await expect(rollback).toBeEnabled();
          await withMalformedReconciliation(control, async () => {
            await page.reload();
            await expect(pending).toBeVisible();
            await expect(rollback).toBeEnabled();
            await noOverflow(page, viewport.width);
            await page.screenshot({
              fullPage: true,
              path: testInfo.outputPath("training-pending-recovery.png"),
            });
            await rollback.click();
            await page
              .getByRole("button", { exact: true, name: "Roll back" })
              .click();
            await expect(pending).toHaveCount(0);
            await control("recovered");
          });
        });
      });
    });

    test(`aggregate outcomes show a matched window: read-only SQL denial at ${viewport.width}px`, async ({
      page,
    }, testInfo) => {
      test.skip(
        !aggregateMode,
        "Requires a seeded synthetic Training database"
      );
      await page.setViewportSize(viewport);
      await page.setExtraHTTPHeaders(operator);
      await withTrainingRelease(async (console, control) => {
        await withMalformedReconciliation(control, async () => {
          await page.goto(`${console.url}/training`);
          await expect(
            page.getByText(
              "Console does not have permission to read training results."
            )
          ).toBeVisible();
          await expect(
            page.getByText(
              "Email reconciliation did not complete successfully."
            )
          ).toHaveCount(0);
          await noOverflow(page, viewport.width);
          await page.screenshot({
            fullPage: true,
            path: testInfo.outputPath("training-read-only-denied.png"),
          });
        });
      }, "denied");
    });

    test(`aggregate outcomes show a matched window: missing artifact view at ${viewport.width}px`, async ({
      page,
    }, testInfo) => {
      test.skip(
        !aggregateMode,
        "Requires a seeded synthetic Training database"
      );
      await page.setViewportSize(viewport);
      await page.setExtraHTTPHeaders(operator);
      await withTrainingRelease(async (console, control) => {
        await control("unlisted-serving");
        await page.goto(`${console.url}/training`);
        const outcomes = page.getByRole("heading", { name: "Email outcomes" });
        const serving = page.getByText("The serving version is unknown.");
        await expect(outcomes).toBeVisible();
        await expect(serving).toBeVisible();
        await withMissingArtifactView(control, async () => {
          await page.reload();
          await expect(
            page.getByText("The training results store cannot be reached.")
          ).toBeVisible();
          await expect(outcomes).toHaveCount(0);
          await expect(serving).toHaveCount(0);
          await noOverflow(page, viewport.width);
          await page.screenshot({
            fullPage: true,
            path: testInfo.outputPath("training-artifact-view-missing.png"),
          });
        });
      }, "read-only");
    });
  }
};
