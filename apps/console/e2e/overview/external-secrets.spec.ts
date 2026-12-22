import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("shows 1Password sync health and requests an audited resync after confirmation", async ({
  console,
  page,
}, info) => {
  const requested: unknown[] = [];
  await page.route(/\/rpc\/actions\/?$/u, async (route) => {
    const requests = route.request().postDataJSON();
    await route.fulfill({
      json: (Array.isArray(requests) ? requests : [requests]).map((request) => {
        let value: unknown = null;
        if (request.tag === "CanExecuteActions") {
          value = true;
        } else if (request.tag === "ExecuteAction") {
          const action = request.payload;
          requested.push(action);
          value = {
            action: action._tag,
            actor: "fixture-operator",
            at: "2026-12-01T01:00:00.000Z",
            id: "fixture-resync",
            phase: "succeeded",
            target: action.target,
          };
        }
        return {
          _tag: "Exit",
          exit: { _tag: "Success", value },
          requestId: request.id,
        };
      }),
    });
  });
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  const panel = page.getByRole("region", { name: "Secret sync" });
  await expect(panel.getByText("1Password", { exact: true })).toBeVisible();
  await expect(panel.getByText("Ready", { exact: true })).toBeVisible();
  await expect(panel.getByText("work/samples-worker")).toBeVisible();
  await expect(panel.getByText("Synced", { exact: true })).toBeVisible();
  const failed = panel
    .getByRole("listitem")
    .filter({ hasText: "sandbox/samples-api" });
  await failed.getByText("sandbox/samples-api").click();
  await expect(failed.getByText("Sync failed", { exact: true })).toBeVisible();
  await expect(
    failed.getByText("The operator could not sync this secret")
  ).toBeVisible();
  await expect(failed.getByText("1h", { exact: true })).toBeVisible();
  await expect(failed.getByText("onepassword (cluster store)")).toBeVisible();
  await expect(failed.locator("time")).toHaveAttribute(
    "datetime",
    "2026-12-01T00:00:00.000Z"
  );

  const button = failed.getByRole("button", { name: "Request resync" });
  await expect(button).toBeVisible();
  await panel.screenshot({
    path: info.outputPath("external-secrets-health.png"),
  });
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Request resync" });
  await expect(dialog).toBeVisible();
  expect(requested).toEqual([]);
  await dialog.getByRole("button", { name: "Request resync" }).click();
  await expect(panel.getByText(/Resync requested/u)).toBeVisible();
  expect(requested).toEqual([
    {
      _tag: "ResyncExternalSecret",
      confirmation: true,
      target: {
        name: "samples-api",
        namespace: "sandbox",
        uid: "fixture-external-secret-samples-api",
      },
    },
  ]);
  await expect(panel.getByText("Sync failed", { exact: true })).toBeVisible();
});
