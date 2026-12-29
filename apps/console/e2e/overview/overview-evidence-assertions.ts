import { expect } from "playwright/test";
import type { Page, TestInfo } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";

export const checkOverviewEvidence = async (
  page: Page,
  server: ConsoleServer,
  info: TestInfo,
  width: number
) => {
  await page.setViewportSize({ height: 950, width });
  await page.goto(server.url);

  const attention = page.locator(".overview-attention");
  const desktop = attention
    .locator("summary")
    .filter({ hasText: "desktop unreachable" });
  await expect(desktop).toHaveCount(1);
  await expect(desktop).toContainText("3 affected routes");
  await expect(attention.getByText("Search", { exact: true })).toBeVisible();
  await expect(
    attention.getByText("No node redundancy: 2 replicas on 1 node", {
      exact: false,
    })
  ).toBeVisible();
  await expect(
    page.locator(".overview-section-stack > :first-child")
  ).toHaveClass("overview-attention");
  await attention.getByRole("link", { name: "View issues" }).focus();
  await page.keyboard.press("Tab");
  await expect(desktop).toBeFocused();
  await page.keyboard.press("Enter");
  const routes = attention.locator(".incident-routes");
  await expect(routes.getByText("Library", { exact: true })).toBeVisible();
  await expect(
    routes.getByText("Stranded proxy", { exact: true })
  ).toBeVisible();
  await expect(routes.getByText("Backend runs on server")).toBeVisible();
  await expect(routes.locator("time")).toHaveCount(3);
  await expect(routes.getByText("Search", { exact: true })).toHaveCount(0);
  await expect(desktop.locator("time")).toHaveAttribute("datetime", /T/u);

  const capacity = page.getByRole("region", { name: "Work T3 capacity" });
  await expect(capacity).toContainText("45.5 GiB");
  await expect(capacity).toContainText("25.0 GiB");
  await expect(capacity).toContainText("20.5 GiB");
  await expect(capacity.getByText("SSD sample time")).toBeVisible();
  await expect(capacity.locator("time")).toHaveAttribute("datetime", /T/u);
  await expect(capacity).toContainText("14.2 GiB used / 16.0 GiB limit");
  await expect(capacity).toContainText(
    "Previous pod exceeded 16 GiB local ephemeral storage"
  );
  await expect(
    capacity.getByRole("link", { name: "View Storage" })
  ).toHaveAttribute("href", /\/storage$/u);
  const protection = page.getByRole("region", {
    name: "Backups & restore drills",
  });
  await expect(protection.getByRole("heading", { level: 3 })).toHaveText([
    "NAS",
    "Photos",
    "Postgres",
    "Work T3",
    "Executor",
  ]);
  await expect(
    protection.getByText("Suspended template", { exact: true })
  ).toBeVisible();
  await expect(protection.getByText("Last verified restore")).toHaveCount(5);
  await expect(protection.getByText("Last completed backup")).toHaveCount(5);
  const dataset = (name: string) =>
    protection.getByRole("listitem").filter({
      has: page.getByRole("heading", { exact: true, name }),
    });
  await expect(dataset("NAS").locator("time")).toHaveCount(2);
  await expect(dataset("NAS")).toContainText("Verified");
  await expect(dataset("Photos")).toContainText("Overdue");
  await expect(dataset("Postgres")).toContainText("Suspended template");
  await expect(dataset("Work T3")).toContainText("Disabled");
  await expect(
    dataset("Executor").getByText("Evidence unavailable")
  ).toHaveCount(2);

  const deploy = page.getByRole("region", { name: "Deploy status" });
  await expect(
    deploy
      .locator("dl > div")
      .filter({ hasText: "Deployed Work T3 revision" })
      .locator("code")
  ).toHaveText("47db8af");
  await expect(
    deploy
      .locator("dl > div")
      .filter({ hasText: "Latest eligible green main" })
      .locator("code")
  ).toHaveText("a3e129c");
  await expect(deploy).toContainText("demo/media · Target node offline");
  await expect(deploy.locator("time")).toHaveAttribute("datetime", /T/u);
  await expect(deploy.getByText("Manual changes")).toHaveCount(0);
  const source = page
    .getByRole("region", { name: "Data provenance" })
    .getByRole("listitem")
    .filter({ hasText: "Connectivity and placement" });
  await expect(source).toContainText("Last checked");
  await expect(source.locator("time")).toHaveAttribute("datetime", /T/u);
  const overview = page.locator(".overview-section-stack");
  await expect(overview.getByRole("button")).toHaveCount(0);
  await expect(overview.locator("form")).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(width);

  const screenshot = info.outputPath(`overview-evidence-${width}.png`);
  await page.screenshot({ fullPage: true, path: screenshot });
  await info.attach(`Overview ${width}px`, {
    contentType: "image/png",
    path: screenshot,
  });
  await desktop.press("Space");
  await expect(routes.getByText("Library", { exact: true })).not.toBeVisible();
  await expect(desktop).toBeFocused();
  await info.attach(`Capacity ${width}px`, {
    body: await capacity.screenshot({
      path: info.outputPath(`overview-capacity-${width}.png`),
    }),
    contentType: "image/png",
  });
  await info.attach(`Backup and restore ${width}px`, {
    body: await protection.screenshot({
      path: info.outputPath(`overview-protection-${width}.png`),
    }),
    contentType: "image/png",
  });
};
