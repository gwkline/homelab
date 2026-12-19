import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("observed workload groups filter, scope, sort and link to scoped member pods", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/workloads`);
  await expect(page.getByRole("heading", { name: "Apps" })).toBeVisible();
  await page.getByText("Filters", { exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Observed workload groups" })
  ).toBeVisible();
  await expect(
    page.getByText("About this list", { exact: true })
  ).toBeVisible();
  await page.getByText("About this list", { exact: true }).click();
  await expect(
    page.getByText(/terminal Pods are excluded from active readiness counts/u)
  ).toBeVisible();
  const completedJob = page.getByRole("row", { name: /done-job/u });
  await expect(
    completedJob.getByText("Completed", { exact: true })
  ).toBeVisible();
  await expect(completedJob).not.toContainText("0/1 running");
  await expect(
    page
      .getByRole("link", { exact: true, name: "knowledge-embedder" })
      .locator("../..")
  ).toContainText("Deployment");
  await expect(
    page.getByRole("row", { name: /knowledge-ingest-4b8d6f5c9/u })
  ).toHaveCount(0);
  const revisions = page.getByRole("checkbox", {
    name: "Show inactive owned revisions",
  });
  await revisions.check();
  await expect(page).toHaveURL(/revisions%3Dall/u);
  await expect(
    page.getByRole("row", { name: /knowledge-ingest-4b8d6f5c9/u })
  ).toBeVisible();
  await expect(page.getByRole("row", { name: /crashy/u })).toContainText("Job");
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await expect(page).toHaveURL(/state=/u);
  await page.getByRole("textbox", { name: "Search workloads" }).fill("crashy");
  await expect(page).toHaveURL(/state=/u);
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("age");
  await expect(page).toHaveURL(/state=/u);
  await expect(page.getByRole("row", { name: /crashy/u })).toBeVisible();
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
  await expect(page.getByRole("row", { name: /crashy/u })).toBeVisible();
  await page.getByRole("link", { exact: true, name: "crashy" }).click();
  await expect(page).toHaveURL(/\/workloads\/sandbox\/Job\/crashy/u);
  await expect(
    page.getByText(
      "Observed pod group · controller inventory is unavailable for this owner kind."
    )
  ).toBeVisible();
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
        page.getByRole("table", { name: "Observed workload groups" })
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
      await expect(
        page.getByRole("heading", { name: "Job crashy" })
      ).toBeVisible();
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
  await expect(page.getByRole("status").first()).toContainText(
    "pods permission-denied"
  );
  await expect(
    page.getByRole("table", { name: "Observed workload groups" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { exact: true, name: "knowledge-ingest" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Retry denied workload feed" })
  ).toBeVisible();
});

test("Deployment detail links the exact owned ReplicaSets and preserves zero counts", async ({
  console,
  page,
}) => {
  await page.goto(
    `${console.url}/workloads/agents/Deployment/knowledge-ingest?state=uid%3Dfake-deployment-knowledge-ingest`
  );
  await expect(
    page.getByRole("heading", { name: "Deployment knowledge-ingest" })
  ).toBeVisible();
  await expect(page.getByText("Desired replicas").locator("..")).toContainText(
    "1"
  );
  await expect(
    page.getByRole("link", { name: "knowledge-ingest-4b8d6f5c9" })
  ).toHaveAttribute("href", /ReplicaSet/u);
});
