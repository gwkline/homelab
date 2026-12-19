import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("saved machine filters survive reload and keep unrelated entries intact", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 850, width: 390 });
  await page.addInitScript(() => {
    if (window.sessionStorage.getItem("saved-filter-seeded") !== "true") {
      window.localStorage.setItem("console.saved-filters.v1", "{invalid");
      window.sessionStorage.setItem("saved-filter-seeded", "true");
    }
  });
  await page.goto(
    `${console.url}/machines?filter=agent-3&readiness=not-ready&role=worker&unhealthy=true&capacity=cpu`
  );
  await page.getByText("Saved views", { exact: true }).click();
  const savedSelect = page.getByRole("combobox", {
    name: "Choose saved filter",
  });
  const nameField = page.getByRole("textbox", { name: "Saved filter name" });

  await nameField.fill("Agent attention");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Filter saved on this device" })
  ).toBeVisible();
  await page.reload();
  await page.getByText("Saved views", { exact: true }).click();
  await expect(savedSelect).toContainText("Agent attention");

  const storedFirst = await page.evaluate(() =>
    window.localStorage.getItem("console.saved-filters.v1")
  );
  expect(storedFirst).toContain('"name":"Agent attention"');
  expect(storedFirst).toContain('"scope":"machines"');
  expect(storedFirst).toContain('"capacity":"cpu"');
  expect(storedFirst).toContain('"readiness":"not-ready"');

  await page.goto(`${console.url}/machines?filter=server`);
  await page.getByText("Saved views", { exact: true }).click();
  await nameField.fill("Server");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(savedSelect).toContainText("Server");
  await nameField.fill("agent ATTENTION");
  await page.getByRole("button", { name: "Save filter" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "already exists" })
  ).toBeVisible();

  await savedSelect.selectOption("Agent attention");
  await nameField.fill("Needs review");
  await page.getByRole("button", { name: "Rename filter" }).click();
  await expect(savedSelect).toContainText("Needs review");
  await savedSelect.selectOption("Server");
  await page
    .getByRole("button", { exact: true, name: "Remove filter" })
    .click();
  await expect(savedSelect).toContainText("Needs review");
  await expect(savedSelect).not.toContainText("Server");

  const storedAfterRemove = await page.evaluate(() =>
    window.localStorage.getItem("console.saved-filters.v1")
  );
  expect(storedAfterRemove).toContain('"name":"Needs review"');
  expect(storedAfterRemove).not.toContain('"name":"Server"');

  await page.goto(`${console.url}/machines?filter=server`);
  await page.getByText("Saved views", { exact: true }).click();
  await savedSelect.selectOption("Needs review");
  await page.getByRole("button", { name: "Open filter" }).click();
  await expect(page).toHaveURL(/filter=agent-3/u);
  await expect(page).toHaveURL(/readiness=not-ready/u);
  await expect(page).toHaveURL(/role=worker/u);
  await expect(page).toHaveURL(/unhealthy=true/u);
  await expect(page).toHaveURL(/capacity=cpu/u);
});

test("invalid saved-filter shapes are ignored safely", async ({
  console,
  page,
}) => {
  await page.addInitScript(() =>
    window.localStorage.setItem(
      "console.saved-filters.v1",
      '[{"name":17,"query":{},"scope":"machines"}]'
    )
  );
  await page.goto(`${console.url}/machines`);
  await page.getByText("Saved views", { exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Choose saved filter" })
  ).toHaveValue("");
  await expect(
    page
      .getByRole("combobox", { name: "Choose saved filter" })
      .getByRole("option")
  ).toHaveCount(1);
});
