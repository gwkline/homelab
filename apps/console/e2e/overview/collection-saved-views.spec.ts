import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import { decodeSavedViews } from "./saved-view-decode.ts";

test("collection saved views persist, restore URL state, and stay scoped", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 850, width: 390 });
  await page.goto(`${console.url}/events?namespace=payments&type=Warning`);
  await expect(
    page.getByRole("searchbox", { name: "Search Events" })
  ).toBeVisible();
  await page.getByText("Saved views", { exact: true }).click();
  const savedSelect = page.getByRole("combobox", {
    name: "Choose saved filter",
  });
  await expect(savedSelect).toBeVisible();
  const nameField = page.getByRole("textbox", { name: "Saved filter name" });
  await nameField.fill("Attention");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "View saved" })
  ).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Search Events" })
  ).toBeVisible();
  await page.getByText("Saved views", { exact: true }).click();
  await expect(savedSelect).toBeVisible();
  await expect(savedSelect).toContainText("Attention");
  await savedSelect.selectOption("Attention");
  await page.getByRole("button", { name: "Open filter" }).click();
  await expect(page).toHaveURL(/namespace=payments/u);
  await expect(page).toHaveURL(/type=Warning/u);

  await nameField.fill("Warnings");
  await page.getByRole("button", { name: "Rename filter" }).click();
  await expect(savedSelect).toContainText("Warnings");

  await page.goto(`${console.url}/workloads?state=degraded`);
  await expect(
    page.getByRole("textbox", { name: "Search workloads" })
  ).toBeVisible();
  await page.getByText("Saved views", { exact: true }).click();
  const workloadSelect = page.getByRole("combobox", {
    name: "Choose saved filter",
  });
  await expect(workloadSelect).toBeVisible();
  await expect(workloadSelect).not.toContainText("Warnings");
  await page
    .getByRole("textbox", { name: "Saved filter name" })
    .fill("Warnings");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(workloadSelect).toContainText("Warnings");
  const storedWithSameName = await page.evaluate(() =>
    window.localStorage.getItem("console.saved-filters.v1")
  );
  const decodedSameNameViews = decodeSavedViews(storedWithSameName);
  const sameNameScopes = decodedSameNameViews
    .filter((view) => view.name === "Warnings")
    .map((view) => view.scope);
  expect(sameNameScopes).toEqual(["events", "workloads"]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.localStorage.getItem("console.saved-filters.v1")
      )
    )
    .toContain('"scope":"events"');

  await page.goto(`${console.url}/events?namespace=other`);
  await expect(
    page.getByRole("searchbox", { name: "Search Events" })
  ).toBeVisible();
  await page.getByText("Saved views", { exact: true }).click();
  await expect(savedSelect).toBeVisible();
  await expect(savedSelect).toContainText("Warnings");
  await savedSelect.selectOption("Warnings");
  await page
    .getByRole("button", { exact: true, name: "Remove filter" })
    .click();
  await expect(savedSelect).not.toContainText("Warnings");
  const stored = await page.evaluate(() =>
    window.localStorage.getItem("console.saved-filters.v1")
  );
  expect(decodeSavedViews(stored)).toEqual([
    { name: "Warnings", query: { state: "degraded" }, scope: "workloads" },
  ]);

  await page.goto(`${console.url}/machines?filter=server`);
  await page.getByText("Saved views", { exact: true }).click();
  await page.getByRole("textbox", { name: "Saved filter name" }).fill("Server");
  await page.getByRole("button", { name: "Save filter" }).click();
  const afterMachineSave = await page.evaluate(() =>
    window.localStorage.getItem("console.saved-filters.v1")
  );
  expect(decodeSavedViews(afterMachineSave)).toEqual(
    expect.arrayContaining([
      {
        name: "Server",
        query: { filter: "server" },
        scope: "machines",
      },
      {
        name: "Warnings",
        query: { state: "degraded" },
        scope: "workloads",
      },
    ])
  );
});
