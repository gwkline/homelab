import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect } from "playwright/test";

import { startConsole, test } from "../parity/harness.ts";

const fixtureWriter = fileURLToPath(
  new URL("../../tests/support/write-fleet-fixture.ts", import.meta.url)
);
const writeFixture = (path: string, state: "fresh" | "expired") =>
  execFileSync(process.execPath, [
    "--experimental-strip-types",
    fixtureWriter,
    path,
    state,
  ]);

for (const width of [390, 1280]) {
  test(`Machines reads the publisher file at ${width}px and recovers after expiry`, async ({
    page,
  }, info) => {
    const path = info.outputPath("fleet-snapshot.json");
    const server = await startConsole(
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
    // slop: the Playwright child-process adapter must close on assertion failure.
    try {
      await page.setViewportSize({ height: 900, width });
      const url = `${server.url}/machines`;
      writeFixture(path, "expired");
      await page.goto(url);
      await expect(page.getByText("Fleet snapshot is stale")).toBeVisible();
      await expect(
        page.getByRole("link", { exact: true, name: "agent-1" })
      ).toBeVisible();
      writeFixture(path, "fresh");
      await page.reload();
      await expect(
        page.getByText("Pending enrollment: wifi-one, wifi-two")
      ).toBeVisible();
      await expect(page.getByText("Fleet snapshot is stale")).toHaveCount(0);
      const link = page.getByRole("link", { exact: true, name: "agent-1" });
      const row = page
        .locator(width === 390 ? ".data-table-card" : "tbody tr")
        .filter({ has: link })
        .filter({ visible: true });
      if (width === 390) {
        await row.locator("summary").click();
      }
      await expect(row.getByText(/3\.5 cores \/ 1\.2/u)).toBeVisible();
      await expect(row.getByText(/Stops .+/u)).toBeVisible();
      await expect(row.getByText(/unknown/iu)).toHaveCount(0);
      if (width === 1280) {
        const overflowing = await page
          .locator(".machines-wide :is(th, td)")
          .evaluateAll((cells) =>
            cells
              .filter((cell) => cell.scrollWidth > cell.clientWidth)
              .map((cell) => cell.textContent)
          );
        expect(overflowing).toEqual([]);
      }
      await page.screenshot({
        fullPage: true,
        path: info.outputPath(`published-list-${width}.png`),
      });
      await link.click();
      await expect(
        page.getByText(
          /model support and free video memory were not measured/iu
        )
      ).toBeVisible();
      const fleet = page.getByRole("region", { name: "Fleet role & compute" });
      await fleet.getByText("Storage breakdown", { exact: true }).click();
      await expect(fleet.getByText("Not measured").first()).toBeVisible();
      await page
        .getByRole("button", { name: "What if this host is offline?" })
        .click();
      const assessment = page.locator("#machine-offline-assessment");
      await expect(
        assessment.getByText(/2 on this host\. These copies share one machine/u)
      ).toBeVisible();
      await expect(
        assessment.getByText(/depends on storage tied to this machine/u)
      ).toBeVisible();
      await page.screenshot({
        fullPage: true,
        path: info.outputPath(`published-detail-${width}.png`),
        style:
          ".shell, .main-col, .main { height: auto !important; overflow: visible !important; }",
      });
    } finally {
      await server.close();
    }
  });
}
