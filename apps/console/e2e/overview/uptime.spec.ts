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

  const checkApp = async (name: string) => {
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
  await page.getByText("Filters", { exact: true }).click();
  const infrastructure = page.getByRole("checkbox", {
    name: "Show infrastructure",
  });
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.check();
  await expect(page).toHaveURL(/infra=all/u);
  await expect(summary.getByText("Outage", { exact: true })).toBeVisible();
  await expect(summary).toContainText("3 of 5");
  await expect(daemon.getByText("Outage", { exact: true })).toBeVisible();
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
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.click();
  await expect(daemon).toBeVisible();
  await page
    .getByRole("button", { exact: true, name: "Clear filters" })
    .click();
  await expect(search).toHaveValue("");
  await expect(infrastructure).not.toBeChecked();
  await expect(daemon).toHaveCount(0);
});
