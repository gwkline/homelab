import { expect } from "playwright/test";
import type { Locator } from "playwright/test";

import { test } from "../parity/harness.ts";
import { faults } from "./machines-faults.ts";
import {
  rowOf,
  settle,
  startFleetConsole,
  writeFixture,
} from "./machines-journey.ts";

const risks = [
  { label: "Quorum loss", state: "lapsed-quorum-loss" },
  { label: "Single-server risk", state: "lapsed-single-server-risk" },
] as const;

const qualifiedOnce = async (assessment: Locator) => {
  await expect(assessment).toContainText(
    /Published assessment:.*Quorum for current conditions has not been verified\./su
  );
  await expect(assessment).not.toContainText(
    /Published assessment:.*Published assessment:/su
  );
  await expect(assessment).not.toContainText(
    /has not been verified\..*has not been verified\./su
  );
};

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

    for (const { label, state } of risks) {
      test(`an expired ${label} stays qualified through a dropped feed`, async ({
        page,
      }, info) => {
        const path = info.outputPath("fleet-snapshot.json");
        writeFixture(path, state);
        const server = await startFleetConsole(path);
        // slop: the Playwright child-process adapter must close on assertion failure.
        try {
          const rpc = await faults(page);
          await page.goto(`${server.url}/machines`);
          const row = await rowOf(page, width, "agent-3");
          const summary = row.getByText(`${label} (unverified)`);
          await expect(summary).toBeVisible();
          await rpc.disconnect();
          await expect(page.getByText(/reconnecting/iu).first()).toBeVisible();
          await expect(summary).toBeVisible();
          await settle(page, width, info, `list-${state}-reconnecting`);
          rpc.reconnect();
          await expect(page.getByText(/reconnecting/iu)).toHaveCount(0);
          await expect(summary).toBeVisible();

          await page.goto(`${server.url}/machines/agent-3`);
          await page
            .getByRole("button", { name: "What if this host is offline?" })
            .click();
          const assessment = page.locator("#machine-offline-assessment");
          const dropped = assessment.getByText("Live readiness", {
            exact: true,
          });
          await qualifiedOnce(assessment);
          await rpc.disconnect();
          await expect(dropped).toBeVisible();
          await qualifiedOnce(assessment);
          await assessment
            .getByText("Voting servers remaining")
            .scrollIntoViewIfNeeded();
          await settle(page, width, info, `detail-${state}-reconnecting`);
          rpc.reconnect();
          await expect(dropped).toHaveCount(0);
          await qualifiedOnce(assessment);
        } finally {
          await server.close();
        }
      });
    }
  });
}
