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
  await expect(summary.getByText("Outage", { exact: true })).toBeVisible();
  await expect(summary).toContainText("6 of 8");
  await expect(summary).toContainText("2 route checks failing");
  await expect(page.getByRole("heading", { name: "Grafana" })).toHaveCount(0);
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
  await expect(summary).toContainText("7 of 10");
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
  await expect(names.first()).toHaveText("Chat Model");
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

const counted = /Services \((?<count>\d+)\)/u;

test("uptime separates route failures from workloads and keeps history opt-in", async ({
  console,
  page,
}) => {
  const row = (name: string) =>
    page.locator(".uptime-service").filter({
      has: page.getByRole("heading", { exact: true, name }),
    });
  const summary = page.getByRole("region", { name: "Service status" });
  const retired = page.getByRole("region", { name: /History/u });
  // oxlint-disable no-await-in-loop -- both windows share one page.
  for (const days of [30, 7]) {
    await page.goto(`${console.url}/uptime${days === 7 ? "?days=7" : ""}`);
    await expect(row("Executor")).toContainText("Route: Failing");
    await expect(row("Executor")).toContainText("Operational");
    await expect(row("T3 Code Desktop")).toContainText(
      "Route: Backend not ready"
    );
    await expect(row("Work T3 Code")).toContainText("Route: Reachable");
    await expect(row("T3 Code")).toContainText("Route: Unverified");
    await expect(row("Grafana")).toHaveCount(0);
    await expect(retired).toHaveCount(0);
    const heading = await page
      .getByRole("heading", { name: counted })
      .textContent();
    const headline = await summary.textContent();

    await page.getByText("Filter", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Show history" }).check();
    await expect(page).toHaveURL(/history=shown/u);
    await expect(
      retired.getByRole("heading", { name: "Grafana" })
    ).toBeVisible();
    await expect(row("Grafana")).toContainText("Not running");
    await expect(summary).toHaveText(headline ?? "");
    await expect(page.getByRole("heading", { name: counted })).toHaveText(
      heading ?? ""
    );
    await page
      .getByRole("button", { name: "Remove filter History Shown" })
      .click();
    await expect(retired).toHaveCount(0);
  }

  // oxlint-enable no-await-in-loop

  const posted = await page.request.post(`${console.url}/api/reachability`, {
    data: {
      results: [{ checkId: "executor-health", latencyMs: 30, outcome: "ok" }],
    },
    headers: {
      origin: console.url,
      "tailscale-user-login": "fixture@example.test",
    },
  });
  expect(posted.status()).toBe(204);
  await page.reload();
  await expect(row("Executor")).toContainText("Route: Reachable");
  await expect(summary).toContainText("1 route check failing");

  const refused = await page.request.post(`${console.url}/api/reachability`, {
    data: { results: [] },
  });
  expect(refused.status()).toBe(403);
  // The worker shares one console, so put the seeded failure back.
  await page.request.post(`${console.url}/api/reachability`, {
    data: {
      results: [
        { checkId: "executor-health", latencyMs: 30, outcome: "server-error" },
      ],
    },
    headers: {
      origin: console.url,
      "tailscale-user-login": "fixture@example.test",
    },
  });
});

for (const [label, width, height] of [
  ["mobile", 390, 844],
  ["desktop", 1280, 900],
] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`uptime fits ${label} in ${colorScheme}`, async ({
      console,
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ height, width });
      const capture = async (view: string) => {
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflow).toBeLessThanOrEqual(0);
        await page.screenshot({
          path: testInfo.outputPath(`uptime-${view}.png`),
        });
      };
      await page.goto(`${console.url}/uptime`);
      await expect(
        page.getByRole("heading", { name: "Executor" })
      ).toBeVisible();
      await capture("current");
      await page.getByRole("button", { name: "Executor details" }).click();
      const checks = page.getByRole("list", { name: "Route checks" });
      await expect(checks).toBeVisible();
      await checks.scrollIntoViewIfNeeded();
      await capture("details");
      await page.goto(`${console.url}/uptime?history=shown`);
      const grafana = page.getByRole("heading", { name: "Grafana" });
      await grafana.scrollIntoViewIfNeeded();
      await capture("history");
    });
  }
}
