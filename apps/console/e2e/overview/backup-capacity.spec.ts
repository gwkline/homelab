import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { test } from "../parity/harness.ts";
import { checkOverviewEvidence } from "./overview-evidence-assertions.ts";

const at = "2026-12-20T02:30:00.000Z";

for (const width of [390, 1280]) {
  test(`Overview evidence is actionable, read-only and keyboard-readable at ${width}`, ({
    console,
    page,
  }, info) => checkOverviewEvidence(page, console, info, width));
}

const cron = { name: "pg-backup", namespace: "database", uid: "fixture-cron" };
const claim = { ...cron, uid: "fixture-claim" };
interface FixtureAction {
  _tag: string;
  storageGi?: number;
  target: typeof claim;
}
const installActionFixture = async (page: Page) => {
  const actions: FixtureAction[] = [];
  const audit: unknown[] = [];
  let requestedGi = 5;
  let backup: {
    activeBackup: string | null;
    activeCleanup: string | null;
    activeDrill: string | null;
    freshness: string;
    lastDrill: { at: string; name: string; outcome: string } | null;
    lastSuccess: string;
    schedule: string;
    target: typeof cron;
  } = {
    activeBackup: null,
    activeCleanup: null,
    activeDrill: null,
    freshness: "overdue",
    lastDrill: null,
    lastSuccess: at,
    schedule: "30 2 * * *",
    target: cron,
  };
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map((request) => {
        let value: unknown;
        if (request.tag === "GetBackupStatus") {
          value = backup;
        } else if (request.tag === "GetPvcStatus") {
          value = {
            canCleanup: true,
            canExpand: true,
            requestedBytes: requestedGi * 1024 ** 3,
            requestedStorage: `${requestedGi}Gi`,
            target: claim,
          };
        } else if (request.tag === "CanExecuteActions") {
          value = true;
        } else if (request.tag === "ListActionAudit") {
          value = audit;
        } else if (request.tag === "ExecuteAction") {
          const action: FixtureAction = request.payload;
          actions.push(action);
          if (action._tag === "TriggerBackup") {
            backup = { ...backup, freshness: "fresh" };
          } else if (action._tag === "RunRestoreDrill") {
            backup = {
              ...backup,
              lastDrill: {
                at,
                name: "pg-restore-drill-fixture",
                outcome: "succeeded",
              },
            };
          } else if (
            action._tag === "ExpandPvc" &&
            action.storageGi !== undefined
          ) {
            requestedGi = action.storageGi;
          } else if (action._tag === "CleanupPvc") {
            backup = { ...backup, activeCleanup: "pg-backup-cleanup-fixture" };
          }
          value = {
            action: action._tag,
            actor: "fixture-operator",
            at,
            id: `fixture-${actions.length}`,
            phase: "succeeded",
            ...(action._tag === "ExpandPvc"
              ? { storageGi: action.storageGi }
              : {}),
            target: action.target,
          };
          audit.unshift(value);
        }
        return {
          _tag: "Exit",
          exit: { _tag: "Success", value },
          requestId: request.id,
        };
      }),
    });
  });
  return actions;
};

test("Storage shows backup evidence, capacity estimates and audited operator controls", async ({
  console,
  page,
}, info) => {
  const actions = await installActionFixture(page);
  await page.routeWebSocket("**/rpc", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll('"pg-primary"', '"pg-backup"')
          : frame
      )
    );
  });
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${console.url}/storage`);
  const panel = page.getByRole("region", {
    name: "Postgres (Knowledge DB): backup & restore drill",
  });
  await expect(
    panel.getByRole("link", {
      name: "View read-only backup and restore evidence for all datasets",
    })
  ).toHaveAttribute("href", "/#overview-protection");
  await expect(panel.getByText("Backup is overdue")).toBeVisible();
  await expect(panel.getByText("No completed drill recorded")).toBeVisible();
  const submit = async (label: string) => {
    await panel.getByRole("button", { name: label }).click();
    const dialog = page.getByRole("dialog", { name: label });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: label }).click();
    await expect(dialog).toBeHidden();
  };
  await submit("Trigger backup now");
  await submit("Run restore drill");
  await expect(panel.getByText("Backup is recent")).toBeVisible();
  await expect(panel.getByText("Passed", { exact: true })).toBeVisible();
  await panel.getByText("Backup details", { exact: true }).click();
  await expect(
    panel.getByText(/Knowledge database backup schedule:/u)
  ).toBeVisible();
  await panel.getByText("Backup details", { exact: true }).click();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("backup-status.png"),
  });

  const table = page.getByRole("table", { name: /^Application volumes on /u });
  await table.getByRole("link", { name: "database/pg-backup" }).click();
  const detail = page.getByRole("region", { name: "database/pg-backup" });
  await expect(detail.getByText(/512\.0 MiB\/day/u)).toBeVisible();
  await expect(detail.getByText("About 92 days")).toBeVisible();
  await detail
    .getByRole("heading", { name: "Capacity trend" })
    .scrollIntoViewIfNeeded();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("capacity-trend.png"),
  });
  await detail.getByRole("button", { name: "Expand volume" }).click();
  const expand = page.getByRole("dialog", { name: "Expand volume" });
  const resize = expand.getByRole("button", { name: "Expand volume" });
  await expand.getByRole("textbox", { name: "Requested size (GiB)" }).fill("5");
  await expect(resize).toBeDisabled();
  await expand.getByRole("textbox", { name: "Requested size (GiB)" }).fill("7");
  await resize.click();
  await expect(detail.getByText("Requested size: 7Gi.")).toBeVisible();

  await page.setViewportSize({ height: 844, width: 390 });
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await detail.getByRole("button", { name: "Clean up old backups" }).click();
  const cleanup = page.getByRole("dialog", { name: "Clean up old backups" });
  const remove = cleanup.getByRole("button", { name: "Clean up old backups" });
  await expect(remove).toBeDisabled();
  await cleanup.getByRole("textbox").fill(claim.name);
  await expect(remove).toBeEnabled();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("cleanup-confirmation.png"),
  });
  await remove.click();
  await expect(panel.getByText("Backup cleanup in progress.")).toBeVisible();
  expect(actions).toEqual([
    { _tag: "TriggerBackup", confirmation: true, target: cron },
    { _tag: "RunRestoreDrill", confirmation: true, target: cron },
    { _tag: "ExpandPvc", confirmation: true, storageGi: 7, target: claim },
    { _tag: "CleanupPvc", confirmation: claim.name, target: claim },
  ]);
  await page.goto(`${console.url}/events`);
  await expect(
    page.getByText(
      /fixture-operator · Expand volume · database\/pg-backup \(7 GiB\) · succeeded/u
    )
  ).toBeVisible();
});

test("Backup volume controls remain reachable without current filesystem readings", async ({
  console,
  page,
}, info) => {
  const actions = await installActionFixture(page);
  await page.goto(`${console.url}/storage`);
  const table = page.getByRole("table", { name: /^Application volumes on /u });
  await expect(
    table.getByRole("link", { name: "database/pg-primary" })
  ).toBeVisible();
  await expect(
    table.getByRole("link", { name: "database/pg-backup" })
  ).toHaveCount(0);
  const panel = page.getByRole("region", {
    name: "Postgres (Knowledge DB): backup & restore drill",
  });
  const link = panel.getByRole("link", { name: "View backup volume" });
  await link.click();
  const detail = page.getByRole("region", { name: "database/pg-backup" });
  await expect(
    detail.getByText("No current filesystem readings for this volume.")
  ).toBeVisible();
  await expect(detail.getByText("Requested size: 5Gi.")).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "Expand volume" })
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: info.outputPath("backup-volume-without-metrics.png"),
  });
  await detail.getByRole("button", { name: "Clean up old backups" }).click();
  const cleanup = page.getByRole("dialog", { name: "Clean up old backups" });
  await cleanup.getByRole("textbox").fill(claim.name);
  await cleanup.getByRole("button", { name: "Clean up old backups" }).click();
  await expect(panel.getByText("Backup cleanup in progress.")).toBeVisible();
  expect(actions).toEqual([
    { _tag: "CleanupPvc", confirmation: claim.name, target: claim },
  ]);
  await detail.getByRole("button", { name: "Close detail" }).click();
  await expect(link).toBeFocused();
});
