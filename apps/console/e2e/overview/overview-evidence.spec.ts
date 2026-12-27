import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const gib = 1024 ** 3;
const at = "2026-02-10T03:00:00.000Z";
const done = (state: string) => ({ lastSuccessAt: at, state });
const none = { lastSuccessAt: null, state: "not-configured" };

const dataset = (
  name: string,
  scope: string,
  backup: object,
  restore: object,
  restoreKind: string
) => ({ backup, name, restore, restoreKind, scope });

const evidence = {
  datasets: [
    dataset(
      "NAS",
      "NAS archive, offsite",
      done("current"),
      done("current"),
      "restore"
    ),
    dataset(
      "Photos",
      "Photo library and database, offsite",
      done("template"),
      { lastSuccessAt: null, state: "disabled" },
      "restore"
    ),
    dataset(
      "Postgres",
      "Knowledge database dump",
      done("overdue"),
      done("current"),
      "dump-read"
    ),
    dataset(
      "Work T3",
      "Both SSD workspace volumes",
      done("failed"),
      none,
      "none"
    ),
    dataset(
      "Executor",
      "Executor data volume",
      { lastSuccessAt: null, state: "unavailable" },
      none,
      "none"
    ),
  ],
  deploy: {
    checkedAt: at,
    deferred: ["agents/statefulset/t3code-desktop"],
    deployed: [{ revision: "aaaaaaa", workloads: 6 }],
    eligible: "b".repeat(40),
    manualRollback: null,
    outcome: "done",
  },
  exposure: {
    ingresses: [
      {
        ingress: { name: "web", namespace: "agents" },
        routes: [{ service: "web" }],
      },
    ],
    services: [
      {
        pods: [{ nodeName: "agent-3" }],
        service: { name: "web", namespace: "agents" },
      },
    ],
  },
  generatedAt: at,
  routes: [],
  work: {
    buildStartBytes: 25 * gib,
    buildStopBytes: 20 * gib,
    ephemeralLimitBytes: 16 * gib,
    ephemeralUsedBytes: 3 * gib,
    eviction: { at, cause: "local-storage-limit" },
    evictionChecked: true,
    sharedAvailableBytes: 45.5 * gib,
    sharedObservedAt: at,
  },
};

test("Overview shows capacity, protection and deploy evidence", async ({
  console,
  page,
}, info) => {
  await page.route("**/api/overview/evidence", (route) =>
    route.fulfill({ json: evidence })
  );
  // oxlint-disable no-await-in-loop -- one page, measured at each size.
  for (const [label, width, height] of [
    ["desktop", 1280, 900],
    ["mobile", 390, 844],
  ] as const) {
    await page.setViewportSize({ height, width });
    await page.goto(console.url);
    const capacity = page.getByRole("region", { name: "Close to breaking" });
    await expect(capacity).toContainText(
      "20.5 GiB above the build start floor"
    );
    await expect(capacity).toContainText("exceeded its local storage limit");
    const protection = page.getByRole("region", { name: "Protected data" });
    await expect(protection.getByRole("heading", { level: 3 })).toHaveCount(5);
    await expect(protection).toContainText("Disabled, never completed");
    await expect(protection).toContainText("Never verified · dump read check");
    const changed = page.getByRole("region", { name: "What changed" });
    await expect(changed).toContainText("aaaaaaa on 6 workloads");
    await expect(changed).toContainText("bbbbbbb");
    expect(
      await page.evaluate(() => document.body.scrollWidth)
    ).toBeLessThanOrEqual(width);
    // The page scrolls inside the shell, so each panel is captured by itself.
    await page.setViewportSize({ height: 2400, width });
    for (const [name, region] of [
      ["capacity", capacity],
      ["protection", protection],
      ["changed", changed],
    ] as const) {
      await region.screenshot({
        path: info.outputPath(`overview-${name}-${label}.png`),
      });
    }
  }
  // oxlint-enable no-await-in-loop
  const storage = page.getByRole("link", { name: "Open Storage" });
  await storage.focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "View automations" })
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/storage/u);
});

test("an incident expands from the keyboard", async ({
  console,
  page,
}, info) => {
  await page.route("**/api/overview/evidence", (route) =>
    route.fulfill({ json: evidence })
  );
  // oxlint-disable no-await-in-loop -- one page, measured at each size.
  for (const [label, width, height] of [
    ["desktop", 1280, 900],
    ["mobile", 390, 844],
  ] as const) {
    await page.setViewportSize({ height, width });
    await page.goto(console.url);
    const attention = page.locator(".overview-attention");
    const summary = attention.getByText(/^Affected \(1\)/u);
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(
      attention.getByText("agents/web: Backend is on this machine")
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`overview-incident-${label}.png`),
    });
  }
  // oxlint-enable no-await-in-loop
});

test("unavailable evidence does not take the page down", async ({
  console,
  page,
}) => {
  await page.route("**/api/overview/evidence", (route) =>
    route.fulfill({ status: 403 })
  );
  await page.goto(console.url);
  await expect(
    page.getByText("Capacity, backup and deploy evidence is unavailable")
  ).toBeVisible();
  await expect(page.locator(".overview-attention")).toBeVisible();
});

test("older revisions after a finished pass are not called behind", async ({
  console,
  page,
}) => {
  await page.route("**/api/overview/evidence", (route) =>
    route.fulfill({
      json: { ...evidence, deploy: { ...evidence.deploy, deferred: [] } },
    })
  );
  await page.goto(console.url);
  const changed = page.getByRole("region", { name: "What changed" });
  await expect(changed).toContainText("aaaaaaa on 6 workloads");
  await expect(changed).not.toContainText("check the deployer run");
});
