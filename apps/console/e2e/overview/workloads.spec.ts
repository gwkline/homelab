import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("observed workload groups filter, scope, sort and link to scoped member pods", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/workloads`);
  await expect(page.getByRole("heading", { name: "Apps" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Apps views" })
  ).toHaveCount(0);
  await expect(
    page.getByRole("list", { exact: true, name: "Apps" })
  ).toBeVisible();
  await expect(
    page.getByText("About this list", { exact: true })
  ).toBeVisible();
  await page.getByText("About this list", { exact: true }).click();
  await expect(
    page.getByText(/Completed and failed pods are excluded/u)
  ).toBeVisible();
  const completedJob = page
    .locator(".app-list > li")
    .filter({ hasText: /done-job/u });
  await expect(
    completedJob.getByText("Completed", { exact: true })
  ).toBeVisible();
  await expect(completedJob).not.toContainText("0/1 running");
  await expect(
    page
      .getByRole("link", { exact: true, name: "Knowledge Embedder" })
      .locator("../..")
  ).toContainText("Waiting for an update");
  await expect(
    page
      .locator(".app-list > li")
      .filter({ hasText: /knowledge-ingest-4b8d6f5c9/u })
  ).toHaveCount(0);
  const revisions = page.getByRole("checkbox", {
    name: "Show app revisions",
  });
  const filter = page.getByText("Filter", { exact: true });
  await filter.click();
  await revisions.check();
  await expect(page).toHaveURL(/revisions%3Dall/u);
  await expect(
    page
      .locator(".app-list > li")
      .filter({ hasText: /knowledge-ingest-4b8d6f5c9/u })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Remove filter Revisions All" })
    .click();
  await filter.click();
  await expect(revisions).not.toBeChecked();
  await revisions.check();
  await expect(
    page.locator(".app-list > li").filter({ hasText: /crashy/u })
  ).toContainText("Keeps restarting");
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await expect(page).toHaveURL(/state=/u);
  await page.getByRole("textbox", { name: "Search workloads" }).fill("crashy");
  await expect(page).toHaveURL(/state=/u);
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("age");
  await expect(page).toHaveURL(/state=/u);
  await expect(
    page.locator(".app-list > li").filter({ hasText: /crashy/u })
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Edit filter Namespace/u }).click();
  await expect(page.getByRole("combobox", { name: "Namespace" })).toHaveValue(
    "sandbox"
  );
  await expect(page.getByRole("combobox", { name: "Sort by" })).toHaveValue(
    "age"
  );
  await expect(
    page.getByRole("textbox", { name: "Search workloads" })
  ).toHaveValue("crashy");
  await expect(
    page.locator(".app-list > li").filter({ hasText: /crashy/u })
  ).toBeVisible();
  await page.getByRole("link", { exact: true, name: "crashy" }).click();
  await expect(page).toHaveURL(/\/workloads\/sandbox\/Job\/crashy/u);
  await expect(page.getByText("1 of 3 containers ready")).toBeVisible();
  const instances = page.locator(".app-instances > li");
  await expect(instances.first()).toContainText(
    "Waiting to retry after 4 restarts"
  );
  await expect(instances.last()).not.toContainText("Waiting to retry");
  const activity = instances
    .first()
    .getByRole("link", { name: "Activity for crashy" });
  await expect(activity).toHaveAttribute(
    "href",
    /objectUid=sandbox-crashy-uid/u
  );
  await activity.click();
  await expect(page).toHaveURL(/events\?.*objectNamespace=sandbox/u);
  await page.goBack();
  await page.locator(".pageheader-crumb-link").click();
  await expect(
    page.getByRole("textbox", { name: "Search workloads" })
  ).toHaveValue("crashy");
  await expect(page.getByRole("combobox", { name: "Sort by" })).toHaveValue(
    "age"
  );
  await expect(page).toHaveURL(/namespace%3Dsandbox/u);
  await page.getByRole("link", { exact: true, name: "crashy" }).click();
  const pod = page.getByRole("link", { exact: true, name: "crashy" });
  await expect(pod).toHaveAttribute("href", "/pods/sandbox/crashy");
  await pod.focus();
  await expect(pod).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pods\/sandbox\/crashy$/u);
  await expect(
    page.getByRole("link", { name: "Job crashy · controller" })
  ).toHaveAttribute("href", /\/workloads\/sandbox\/Job\/crashy/u);
});

test("workload views fit narrow and wide layouts and pass axe in both themes", async ({
  console,
  page,
}, testInfo) => {
  // oxlint-disable no-await-in-loop -- each viewport and theme must settle before capture.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ height: 900, width });
    for (const theme of ["light", "dark"] as const) {
      await page.goto(`${console.url}/workloads`);
      const toggle = page.getByRole("button", { name: /theme/iu });
      const activeTheme = await page
        .locator(".shell")
        .getAttribute("data-theme");
      if (activeTheme !== theme) {
        await toggle.click();
      }
      await expect(
        page.getByRole("list", { exact: true, name: "Apps" })
      ).toBeVisible();
      expect(
        await page.evaluate(() => document.body.scrollWidth)
      ).toBeLessThanOrEqual(width);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`workloads-${theme}-${width}.png`),
      });
      const collectionAxe = await new AxeBuilder({ page }).analyze();
      expect(collectionAxe.violations).toEqual([]);
      await page.goto(`${console.url}/workloads/sandbox/Job/crashy`);
      await expect(page.getByRole("heading", { name: "crashy" })).toBeVisible();
      await expect(
        page.getByRole("link", { exact: true, name: "crashy" })
      ).toBeVisible();
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`workload-detail-${theme}-${width}.png`),
      });
      const detailAxe = await new AxeBuilder({ page }).analyze();
      expect(detailAxe.violations).toEqual([]);
    }
  }
});

test("denied Pod inventory remains visible beside independent workload feeds", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(`${deniedConsole.url}/workloads`);
  await expect(page.locator(".app-notice")).toContainText(
    "No access to instance data"
  );
  await expect(
    page.getByRole("list", { exact: true, name: "Apps" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "Knowledge Ingest" })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Retry" })).toBeVisible();
});

test("Deployment detail links the exact owned ReplicaSets and preserves zero counts", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/workloads/agents/Deployment/knowledge-ingest?state=uid%3Dfake-deployment-knowledge-ingest`
  );
  await expect(
    page.getByRole("heading", { name: "Knowledge Ingest" })
  ).toBeVisible();
  await expect(page.getByText("Desired replicas")).toBeHidden();
  await page.getByText("Technical details").click();
  await expect(page.getByText("Desired replicas").locator("..")).toContainText(
    "1"
  );
  await expect(
    page.getByRole("link", { name: "knowledge-ingest-4b8d6f5c9" })
  ).toHaveAttribute("href", /ReplicaSet/u);
});

test("Apps hides infrastructure unless opted in and keeps readable and technical names searchable", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/workloads`);
  const metrics = page.getByRole("link", {
    exact: true,
    name: "VictoriaMetrics",
  });
  const embedder = page.getByRole("link", {
    exact: true,
    name: "Knowledge Embedder",
  });
  await expect(embedder).toBeVisible();
  await expect(metrics).toHaveCount(0);
  const filter = page.getByText("Filter", { exact: true });
  await filter.click();
  const infrastructure = page.getByRole("checkbox", {
    name: "Show infrastructure",
  });
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.check();
  await expect(page).toHaveURL(/infra%3Dall/u);
  await expect(metrics).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Edit filter Infrastructure Shown" })
    .click();
  await expect(infrastructure).toBeChecked();
  await expect(infrastructure).toBeFocused();
  await infrastructure.uncheck();
  await infrastructure.check();
  await page
    .getByRole("button", { name: "Remove filter Infrastructure Shown" })
    .click();
  await expect(metrics).toHaveCount(0);
  await filter.click();
  await expect(infrastructure).not.toBeChecked();
  await infrastructure.click();
  await expect(metrics).toBeVisible();
  await page
    .getByRole("button", { exact: true, name: "Clear filters" })
    .click();
  await filter.click();
  await expect(infrastructure).not.toBeChecked();
  await expect(metrics).toHaveCount(0);

  const search = page.getByRole("textbox", { name: "Search workloads" });
  await search.fill("prepare documents");
  await expect(embedder).toBeVisible();
  await expect(
    page.getByRole("list", { exact: true, name: "Apps" }).getByRole("listitem")
  ).toHaveCount(1);
  await search.fill("knowledge-embedder");
  await expect(embedder).toBeVisible();
  await embedder.click();
  await expect(
    page.getByRole("heading", { name: "Knowledge Embedder" })
  ).toBeVisible();
  await expect(
    page.getByText("Prepare documents for search by meaning.")
  ).toBeVisible();
  await page.getByText("Technical details").click();
  await expect(
    page.getByText("knowledge-embedder", { exact: true })
  ).toBeVisible();
});
