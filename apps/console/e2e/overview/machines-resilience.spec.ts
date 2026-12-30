import { rmSync, writeFileSync } from "node:fs";

import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";
import { faults } from "./machines-faults.ts";
import {
  link,
  rowOf,
  settle,
  startFleetConsole,
  writeFixture,
} from "./machines-journey.ts";

const unreachable = (page: Page) =>
  page.getByRole("alert").filter({ hasText: "The cluster is unreachable." });

for (const width of [390, 1440]) {
  test.describe(`Machines resilience at ${width}px`, () => {
    test.use({ viewport: { height: 900, width } });

    test("slow list reads show loading, then rows", async ({
      console,
      page,
    }, info) => {
      const rpc = await faults(page);
      rpc.hold("WatchMachines", "GetMachineFleetSnapshot");
      await page.goto(`${console.url}/machines`);
      await expect(page.getByText("Connecting to the cluster…")).toBeVisible();
      await expect(link(page, "agent-1")).toHaveCount(0);
      await settle(page, width, info, "list-loading");
      rpc.release("WatchMachines");
      await expect(link(page, "agent-1")).toBeVisible();
      await expect(page.getByText(/Pending enrollment/u)).toHaveCount(0);
      rpc.release("GetMachineFleetSnapshot");
      await expect(
        page.getByText("Pending enrollment: pending-desktop")
      ).toBeVisible();
      await expect(page.getByText("Connecting to the cluster…")).toHaveCount(0);
    });

    test("slow detail reads show loading for each section, then facts", async ({
      console,
      page,
    }, info) => {
      const rpc = await faults(page);
      rpc.hold("WatchMachines", "GetMachineLoad", "WatchMachinePods");
      await page.goto(`${console.url}/machines/agent-1`);
      await expect(
        page.getByText("Connecting…", { exact: true })
      ).toBeVisible();
      await settle(page, width, info, "detail-loading");
      rpc.release("WatchMachines");
      await expect(
        page.getByRole("region", { name: "Fleet role & compute" })
      ).toBeVisible();
      await expect(
        page.getByText("Reading this machine's load…")
      ).toBeVisible();
      rpc.release("GetMachineLoad");
      rpc.release("WatchMachinePods");
      await expect(page.getByText("Reading this machine's load…")).toHaveCount(
        0
      );
      await expect(
        page.getByRole("region", { name: "Actual utilization" })
      ).toBeVisible();
    });

    for (const [name, path] of [
      ["list", "/machines"],
      ["detail", "/machines/agent-1"],
    ] as const) {
      test(`a ${name} connection lost before data offers a working retry`, async ({
        console,
        page,
      }, info) => {
        const rpc = await faults(page);
        rpc.hold("WatchMachines");
        // A used skip link leaves its fragment in the address.
        await page.goto(`${console.url}${path}#main`);
        await expect(page.getByText(/^Connecting/u).first()).toBeVisible();
        await rpc.disconnect();
        await expect(unreachable(page)).toBeVisible();
        await expect(page.getByText(/^Connecting/u)).toHaveCount(0);
        await settle(page, width, info, `${name}-unreachable`);
        rpc.reconnect();
        await unreachable(page).getByRole("link", { name: "Retry" }).click();
        await expect(unreachable(page)).toHaveCount(0);
        await expect(
          name === "list"
            ? link(page, "agent-1")
            : page.getByRole("region", { name: "Fleet role & compute" })
        ).toBeVisible();
      });
    }

    test("a connection lost after data keeps rows and resumes on its own", async ({
      console,
      page,
    }, info) => {
      const rpc = await faults(page);
      await page.goto(`${console.url}/machines`);
      await expect(link(page, "agent-1")).toBeVisible();
      const results = page.locator(".machines-results");
      const feed = page.getByRole("group", { name: "Machine feed status" });
      await expect(feed).toContainText("Live");
      await expect(results.getByText(/^Reconnecting ·/u)).toHaveCount(0);
      await rpc.disconnect();
      await expect(results.getByText(/^Reconnecting ·/u)).toBeVisible();
      await expect(feed).toContainText("Reconnecting");
      await expect(link(page, "agent-1")).toBeVisible();
      await settle(page, width, info, "list-reconnecting");
      rpc.reconnect();
      await expect(results.getByText(/^Reconnecting ·/u)).toHaveCount(0);
      await expect(feed).toContainText("Live");
    });

    test("a fleet read cut off mid-request is named and recovers in place", async ({
      console,
      page,
    }, info) => {
      test.setTimeout(75_000);
      const rpc = await faults(page);
      rpc.hold("GetMachineFleetSnapshot");
      await page.goto(`${console.url}/machines`);
      await expect(link(page, "agent-1")).toBeVisible();
      await rpc.disconnect();
      const notice = page.getByText("Fleet snapshot unavailable");
      await expect(notice).toBeVisible();
      const row = await rowOf(page, width, "agent-1");
      await expect(row.getByText("Not assessed")).toBeVisible();
      await settle(page, width, info, "list-fleet-failed");
      rpc.reconnect();
      await expect(notice).toHaveCount(0, { timeout: 25_000 });
      await expect(row.getByText("Not assessed")).toHaveCount(0);
    });

    test("load and instance reads cut off mid-request offer a working retry", async ({
      console,
      page,
    }, info) => {
      const rpc = await faults(page);
      rpc.hold("GetMachineLoad", "WatchMachinePods");
      await page.goto(`${console.url}/machines/agent-1`);
      const fleet = page.getByRole("region", { name: "Fleet role & compute" });
      await expect(fleet).toBeVisible();
      await rpc.disconnect();
      const load = page
        .getByRole("alert")
        .filter({ hasText: "The load query failed." });
      const instances = page
        .getByRole("alert")
        .filter({ hasText: "Instances unavailable." });
      await expect(load).toBeVisible();
      await expect(instances).toBeVisible();
      await expect(fleet).toBeVisible();
      await settle(page, width, info, "detail-load-failed");
      rpc.reconnect();
      await load.getByRole("link", { name: "Retry" }).click();
      await expect(load).toHaveCount(0);
      await expect(instances).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "Actual utilization" })
      ).toBeVisible();
    });

    test("missing, malformed and stale snapshots recover in place", async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      const path = info.outputPath("fleet-snapshot.json");
      const server = await startFleetConsole(path);
      // slop: the Playwright child-process adapter must close on assertion failure.
      try {
        const missing = page.getByText("Fleet snapshot could not be read");
        const stale = page.getByText("Fleet snapshot is stale");
        const malformed = page.getByText(
          "Fleet snapshot has an invalid format"
        );
        await page.goto(`${server.url}/machines`);
        await expect(missing).toBeVisible();
        const row = await rowOf(page, width, "agent-1");
        await expect(row.getByText("Not assessed")).toBeVisible();
        await settle(page, width, info, "list-missing");

        writeFileSync(path, "{");
        await expect(malformed).toBeVisible({ timeout: 25_000 });
        writeFixture(path, "expired");
        await expect(stale).toBeVisible({ timeout: 25_000 });
        await expect(row.getByText("Not assessed")).toBeVisible();
        await settle(page, width, info, "list-stale");

        await link(page, "agent-1").click();
        const fleet = page.getByRole("region", {
          name: "Fleet role & compute",
        });
        await expect(stale).toBeVisible();
        await page
          .getByRole("button", { name: "What if this host is offline?" })
          .click();
        const assessment = page.locator("#machine-offline-assessment");
        await expect(assessment).toBeVisible();
        await expect(assessment.getByRole("heading")).toHaveCount(0);
        await settle(page, width, info, "detail-stale");

        rmSync(path);
        await expect(missing).toBeVisible({ timeout: 25_000 });
        await settle(page, width, info, "detail-missing");
        writeFixture(path, "fresh");
        await expect(missing).toHaveCount(0, { timeout: 25_000 });
        await expect(
          fleet.getByText("Enrolled", { exact: true })
        ).toBeVisible();
        await expect(assessment.getByRole("heading").first()).toBeVisible();
        await settle(page, width, info, "detail-recovered");
      } finally {
        await server.close();
      }
    });
  });
}
