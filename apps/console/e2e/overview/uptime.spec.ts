import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("uptime links only to observed fixture apps and keeps keyboard focus in history", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/uptime`);
  const daemon = page.locator(".uptime-service").filter({
    has: page.getByRole("heading", { name: "Node Exporter" }),
  });
  const summary = page.getByRole("region", { name: "Service status" });
  await expect(summary.getByText("Degraded", { exact: true })).toBeVisible();
  await expect(summary).toContainText("2 of 3");
  await expect(daemon).toHaveCount(0);
  await expect(
    page.getByText(/Based on hourly Kubernetes readiness samples/u)
  ).toHaveCount(0);

  const retrieval = page.getByRole("group", {
    name: "agents/knowledge-retrieval daily history (UTC)",
  });
  const retrievalDetails = page.getByRole("button", {
    name: "Knowledge Retrieval details",
  });
  await expect(retrieval).toHaveCount(0);
  await retrievalDetails.focus();
  await retrievalDetails.press("Enter");
  await expect(retrievalDetails).toHaveAttribute("aria-expanded", "true");
  const days = retrieval.getByRole("button");
  await expect(days).toHaveCount(30);
  await days.last().focus();
  await days.last().press("ArrowLeft");
  await expect(days.nth(28)).toBeFocused();
  await days.nth(28).press("Home");
  await expect(days.first()).toBeFocused();
  await expect(days.first()).toHaveAttribute("aria-pressed", "true");
  const scrolled = await days.first().evaluate((element) =>
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowLeft",
      })
    )
  );
  expect(scrolled).toBe(false);
  await days.first().press("End");
  await expect(days.last()).toBeFocused();
  await retrievalDetails.click();
  await expect(retrieval).toHaveCount(0);
  await expect(retrievalDetails).toBeFocused();

  const checkApp = async (name: string) => {
    await page.getByRole("button", { name: `${name} details` }).click();
    await page.getByRole("link", { name: `View ${name} in Apps` }).click();
    await expect(
      page.getByRole("heading", { exact: true, name })
    ).toBeVisible();
    await page.goBack();
  };
  await checkApp("Knowledge Retrieval");
  await checkApp("Knowledge Embedder");
  await checkApp("Knowledge Ingest");
  await checkApp("Hermes");
  await page.getByText("Filter", { exact: true }).click();
  const infrastructure = page.getByRole("checkbox", {
    name: "Show infrastructure",
  });
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.check();
  await expect(page).toHaveURL(/infra=all/u);
  await expect(summary.getByText("Outage", { exact: true })).toBeVisible();
  await expect(summary).toContainText("3 of 5");
  await expect(daemon.getByText("Outage", { exact: true })).toBeVisible();
  await page.getByText("Filter", { exact: true }).click();
  await daemon.getByRole("button", { name: "Node Exporter details" }).click();
  await expect(daemon.getByRole("link")).toHaveCount(0);
  await checkApp("VictoriaMetrics");
  await page.reload();
  await page
    .getByRole("button", { name: "Edit filter Infrastructure Shown" })
    .click();
  await expect(infrastructure).toBeChecked();
  await expect(infrastructure).toBeFocused();
  await infrastructure.uncheck();
  await infrastructure.check();
  const search = page.getByRole("textbox", { name: "Search services" });
  await search.fill("metrics from each machine");
  await expect(daemon).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "VictoriaMetrics" })
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Remove filter Infrastructure Shown" })
    .click();
  await expect(page.getByText("No matching services.")).toBeVisible();
  await page.getByText("Filter", { exact: true }).click();
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.click();
  await expect(daemon).toBeVisible();
  await page
    .getByRole("button", { exact: true, name: "Clear filters" })
    .click();
  await expect(search).toHaveValue("");
  await page.getByText("Filter", { exact: true }).click();
  await expect(infrastructure).not.toBeChecked();
  await expect(daemon).toHaveCount(0);
});

test("uptime keeps sort in the URL and shows details for the selected window", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/uptime`);
  const sort = page.getByRole("combobox", { name: "Sort services" });
  await sort.selectOption("name");
  await expect(page).toHaveURL(/sort=name/u);
  const names = page.locator(".uptime-service").getByRole("heading");
  await expect(names.first()).toHaveText("Hermes");
  await page.reload();
  await expect(sort).toHaveValue("name");
  await page
    .getByRole("button", { name: "Knowledge Retrieval details" })
    .click();
  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page).toHaveURL(/days=7/u);
  await expect(sort).toHaveValue("name");
  const history = page.getByRole("group", {
    name: "agents/knowledge-retrieval daily history (UTC)",
  });
  await expect(history.getByRole("button")).toHaveCount(7);
});
