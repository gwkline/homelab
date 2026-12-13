import { mkdirSync } from "node:fs";

import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const evidence = "/data/recovery/console-plan-v1/589-workloads";

test("observed workload groups filter, scope, sort and link to scoped member pods", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/workloads`);
  await expect(page.getByRole("heading", { name: "Workloads" })).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Observed workload groups" })
  ).toBeVisible();
  await expect(
    page.getByText(/pod-derived counts and health only/u)
  ).toBeVisible();
  await expect(page.getByRole("row", { name: /crashy/u })).toContainText("Job");
  await page
    .getByRole("combobox", { name: "Namespace" })
    .selectOption("sandbox");
  await expect(page).toHaveURL(/state=/u);
  await page
    .getByRole("searchbox", { name: "Search workloads" })
    .fill("crashy");
  await expect(page).toHaveURL(/state=/u);
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("age");
  await expect(page).toHaveURL(/state=/u);
  await expect(page.getByRole("row", { name: /crashy/u })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Namespace" })).toHaveValue(
    "sandbox"
  );
  await expect(page.getByRole("combobox", { name: "Sort by" })).toHaveValue(
    "age"
  );
  await expect(
    page.getByRole("searchbox", { name: "Search workloads" })
  ).toHaveValue("crashy");
  await expect(page.getByRole("row", { name: /crashy/u })).toBeVisible();
  await page.getByRole("link", { exact: true, name: "crashy" }).click();
  await expect(page).toHaveURL(/\/workloads\/sandbox\/Job\/crashy/u);
  await expect(
    page.getByText(
      "Controller/spec/rollout inventory unavailable from the current feed."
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
}) => {
  mkdirSync(evidence, { mode: 0o700, recursive: true });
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
        path: `${evidence}/workloads-${theme}-${width}.png`,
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
        path: `${evidence}/workload-detail-${theme}-${width}.png`,
      });
      const detailAxe = await new AxeBuilder({ page }).analyze();
      expect(detailAxe.violations).toEqual([]);
    }
  }
});

test("initial workload feed denial is explicit and retryable", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(`${deniedConsole.url}/workloads`);
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
  await page.getByRole("link", { name: "Retry" }).click();
  await expect(page.getByRole("alert")).toContainText("Pod access denied");
});
