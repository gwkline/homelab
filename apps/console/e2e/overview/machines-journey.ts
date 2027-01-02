import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect } from "playwright/test";
import type { Page, TestInfo } from "playwright/test";

import { startConsole } from "../parity/harness.ts";

const fixtureWriter = fileURLToPath(
  new URL("../../tests/support/write-fleet-fixture.ts", import.meta.url)
);
export const writeFixture = (
  path: string,
  state:
    | "fresh"
    | "expired"
    | "lapsed"
    | "lapsed-quorum-loss"
    | "lapsed-single-server-risk"
    | "retained"
) =>
  execFileSync(process.execPath, [
    "--experimental-strip-types",
    fixtureWriter,
    path,
    state,
  ]);

export const startFleetConsole = (path: string) =>
  startConsole(
    false,
    undefined,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    "available",
    false,
    { fleetSnapshotPath: path }
  );

export const link = (page: Page, name: string) =>
  page.getByRole("link", { exact: true, name });

export const rowOf = async (page: Page, width: number, name: string) => {
  const row = page
    .locator(width < 600 ? ".data-table-card" : "tbody tr")
    .filter({ has: link(page, name) })
    .filter({ visible: true });
  if (width < 600 && (await row.locator("details[open]").count()) === 0) {
    await row.locator("summary").click();
  }
  return row;
};

export const settle = async (
  page: Page,
  width: number,
  info: TestInfo,
  name: string
) => {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(width);
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath(`${name}-${width}.png`),
  });
};
