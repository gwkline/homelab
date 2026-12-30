import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import {
  rowOf,
  settle,
  startFleetConsole,
  writeFixture,
} from "./machines-journey.ts";

for (const width of [390, 1440]) {
  test.describe(`Machines lapsed assessment at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test("an expired assessment in a fresh snapshot makes no quorum claim", async ({
      page,
    }, info) => {
      const path = info.outputPath("fleet-snapshot.json");
      writeFixture(path, "lapsed");
      const server = await startFleetConsole(path);
      // slop: the Playwright child-process adapter must close on assertion failure.
      try {
        await page.goto(`${server.url}/machines`);
        const row = await rowOf(page, width, "agent-3");
        await expect(row.getByText("Not verified")).toBeVisible();
        await page.goto(`${server.url}/machines/agent-3`);
        await page
          .getByRole("button", { name: "What if this host is offline?" })
          .click();
        const assessment = page.locator("#machine-offline-assessment");
        await expect(
          assessment.getByText("Stale offline assessment")
        ).toBeVisible();
        await expect(assessment.getByText("Quorum unknown")).toBeVisible();
        await expect(assessment).toContainText(
          /Voting servers remaining:\s*Unknown/u
        );
        await expect(assessment.getByText(/Quorum retained/u)).toHaveCount(0);
        await assessment.getByText("Quorum unknown").scrollIntoViewIfNeeded();
        await settle(page, width, info, "detail-lapsed-assessment");
      } finally {
        await server.close();
      }
    });
  });
}
