import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";

const machineLink = (page: Page, name: string) =>
  page.getByRole("link", { exact: true, name });

const screenshotNames = new Map([
  ["1280-light", "desktop-light"],
  ["390-dark", "phone-dark"],
]);

const assertLayout = async (page: Page, width: number) => {
  const scrollWidth = await page.evaluate(() =>
    Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
  );
  expect(scrollWidth).toBeLessThanOrEqual(width);
  const report = await new AxeBuilder({ page }).analyze();
  expect(report.violations).toEqual([]);
};

const capture = (page: Page, path: string) =>
  page.screenshot({
    animations: "disabled",
    fullPage: true,
    path,
    style: `
      .shell, .main-col { height: auto !important; overflow: visible !important; }
      .main { overflow: visible !important; }
      .machines-wide .table-viewport { max-height: none !important; overflow: visible !important; }
    `,
  });

const assertList = async (page: Page, width: number) => {
  const row = width === 390 ? ".data-table-card" : "tbody tr";
  const machine = (name: string) =>
    page
      .locator(row)
      .filter({ has: machineLink(page, name) })
      .filter({ visible: true });
  const worker = machine("agent-1");
  const verified = machine("agent-2");
  await expect(
    page.getByText("Pending enrollment: pending-desktop")
  ).toBeVisible();
  await expect(machineLink(page, "pending-desktop")).toHaveCount(0);
  await expect(machine("agent-3")).toContainText("Unregistered");
  await expect(worker).toContainText("Worker");
  await expect(worker).toContainText("scheduling paused");
  await expect(verified).toContainText("Control-plane server (actual: Worker)");
  await expect(
    worker.getByRole("meter", { name: "cpu usage of agent-1" })
  ).toBeVisible();
  if (width === 390) {
    await worker.locator("summary").click();
    await verified.locator("summary").click();
  }
  await expect(
    worker.getByText("14 cores / 4.5 cores", { exact: width === 390 })
  ).toBeVisible();
  await expect(worker.getByText(/VRAM unknown/iu)).toBeVisible();
  await expect(worker.getByText(/opportunistic/u)).toBeVisible();
  await expect(verified.getByText(/\bVerified\b/u)).toBeVisible();
  if (width === 390) {
    await expect(
      worker.getByText("Physical volumes", { exact: true })
    ).toBeVisible();
    await worker.locator("summary").click();
    await verified.locator("summary").click();
  }
  const sort = page.getByRole("combobox", { name: "Sort machines" });
  const machineRows = page.locator(row).filter({ visible: true });
  await expect(machineRows.first()).toContainText("agent-1");
  await sort.selectOption("roles");
  await expect(machineRows.first()).toContainText("server");
  await page.getByRole("button", { name: "Sort descending" }).click();
  await expect(machineRows.first()).toContainText("agent-1");
  await sort.selectOption("name");
  await expect(machineRows.first()).toContainText("agent-1");
};

const assertFleetDetail = async (page: Page) => {
  const fleet = page.getByRole("region", { name: "Fleet role & compute" });
  await expect(
    fleet.locator("dt").filter({ hasText: "Declared role" }).locator("+ dd")
  ).toHaveText("Worker");
  await expect(
    fleet.locator("dt").filter({ hasText: "Actual role" }).locator("+ dd")
  ).toHaveText("Worker");
  await expect(fleet.getByText("Enrolled", { exact: true })).toBeVisible();
  await expect(
    fleet.getByText("14 cores / 4.5 cores", { exact: true })
  ).toBeVisible();
  await expect(
    fleet.getByText("28 GiB / 8 GiB", { exact: true })
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Actual utilization" })
      .locator(".ts-frame")
  ).toHaveCount(3);
  await expect(fleet.getByText("Synthetic GPU", { exact: true })).toBeVisible();
  await expect(
    fleet.locator("dt").filter({ hasText: "Available VRAM" }).locator("+ dd")
  ).toHaveText("Unknown");
  const storage = fleet.getByText("Storage breakdown", { exact: true });
  await storage.click();
  const breakdown = fleet
    .getByRole("term")
    .filter({ hasText: /^(?:System|Scratch|Physical volumes|PVCs)$/u });
  await expect(breakdown).toHaveText([
    "System",
    "Scratch",
    "Physical volumes",
    "PVCs",
  ]);
  await expect(
    breakdown.filter({ hasText: "Scratch" }).locator("+ dd")
  ).toHaveText("8 GiB used · 24 GiB free · 32 GiB capacity");
  await expect(
    breakdown.filter({ hasText: "PVCs" }).locator("+ dd")
  ).toHaveText("Unknown used · Unknown free · Unknown capacity");
  await storage.click();
  return storage;
};

const assertImpact = async (page: Page) => {
  const assessment = page.locator("#machine-offline-assessment");
  await expect(assessment.getByRole("heading")).toHaveText([
    "Confirmed survivors",
    "Single-host / pinned outages",
    "Capacity blockers",
    "Dependent routes",
    "Unknowns",
    "Same-host replicas",
    "Quorum impact",
    "Maintenance blockers",
  ]);
  await expect(
    assessment.getByText(/Build cache: 2 on this host/u)
  ).toBeVisible();
  await expect(assessment.getByText("Single-server risk")).toBeVisible();
  await expect(assessment.getByText("Combined-loss capacity")).toBeVisible();
  await expect(
    assessment.getByText("Voting servers remaining: Unknown")
  ).toBeVisible();
  await expect(
    assessment.getByText(
      /The build cache is pinned to local storage.*Observed/u
    )
  ).toBeVisible();
  await expect(
    assessment.locator('time[datetime="2026-12-01T09:58:00Z"]')
  ).toHaveText("2026-12-01 09:58:00 UTC");
  await expect(
    assessment.locator('time[datetime="2026-12-01T09:57:00Z"]')
  ).toHaveText("2026-12-01 09:57:00 UTC");
  const links = assessment.getByRole("navigation", {
    name: "Offline impact details",
  });
  await expect(links.getByRole("link", { name: "Workloads" })).toHaveAttribute(
    "href",
    "/pods"
  );
  await expect(links.getByRole("link", { name: "Storage" })).toHaveAttribute(
    "href",
    "/storage?node=agent-1"
  );
  await expect(links.getByRole("link", { name: "Uptime" })).toHaveAttribute(
    "href",
    "/uptime"
  );
  await expect(
    page.getByRole("button", { name: /drain|reboot|launch.*job|run.*job/iu })
  ).toHaveCount(0);
};

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"]) {
    test(`fleet evidence and offline impact at ${width}px in ${theme}`, async ({
      console,
      page,
    }, info) => {
      await page.setViewportSize({ height: 900, width });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${console.url}/machines`);
      const shell = page.locator(".shell");
      if ((await shell.getAttribute("data-theme")) !== theme) {
        await page.getByRole("button", { name: /theme/iu }).click();
      }
      await expect(shell).toHaveAttribute("data-theme", theme);
      if (width === 1280) {
        await page.getByRole("button", { exact: true, name: "Panel" }).click();
      }
      const shot = screenshotNames.get(`${width}-${theme}`);
      await assertList(page, width);
      await assertLayout(page, width);
      if (shot) {
        await capture(page, info.outputPath(`machines-list-${shot}.png`));
      }
      await machineLink(page, "agent-1").click();
      const storage = await assertFleetDetail(page);
      const preview = page.getByRole("button", {
        name: "What if this host is offline?",
      });
      const assessment = page.locator("#machine-offline-assessment");
      await expect(assessment).toBeHidden();
      await expect(storage).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(preview).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(preview).toHaveAttribute("aria-expanded", "true");
      await assertImpact(page);
      await assertLayout(page, width);
      if (shot) {
        await capture(
          page,
          info.outputPath(`machine-detail-offline-${shot}.png`)
        );
      }
      await expect(preview).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(preview).toHaveAttribute("aria-expanded", "false");
      await expect(preview).toBeFocused();
      await expect(assessment).toBeHidden();
    });
  }
}

test("the live Machines list recovers in place after a reconnecting watch", async ({
  console,
  page,
}) => {
  test.setTimeout(55_000);
  let recovering = false;
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        !recovering &&
          typeof frame === "string" &&
          frame.includes('"machines":[')
          ? frame.replaceAll('"status":"live"', '"status":"reconnecting"')
          : frame
      )
    );
  });
  const url = `${console.url}/machines?filter=agent-1`;
  await page.goto(url);
  const feed = page.locator(".machines-results");
  await expect(feed.getByText(/^Reconnecting ·/u)).toBeVisible();
  await expect(machineLink(page, "agent-1")).toBeVisible();
  await expect(
    page.getByText("Pending enrollment: pending-desktop")
  ).toBeVisible();
  recovering = true;
  await expect(feed.getByText(/^Reconnecting ·/u)).toBeHidden({
    timeout: 45_000,
  });
  await expect(machineLink(page, "agent-1")).toBeVisible();
  await expect(machineLink(page, "agent-2")).toHaveCount(0);
  await expect(
    page.getByText("Pending enrollment: pending-desktop")
  ).toBeVisible();
  await expect(page).toHaveURL(url);
});
