import type { Locator, Page } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const follow = async (page: Page, link: Locator) => {
  await link.focus();
  await expect(link).toBeFocused();
  const destination = await link.evaluate(
    (element: HTMLAnchorElement) => element.href
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(destination);
  await expect(page.locator("#main h1")).toBeVisible();
};

const back = async (page: Page, link: Locator) => {
  await page.goBack();
  await expect(link).toBeVisible();
  await expect(link).toBeFocused({ timeout: 2500 });
};

for (const width of [390, 1280]) {
  test(`Overview to failed run and back at ${width}`, async ({
    console,
    page,
  }) => {
    await page.setViewportSize({ height: 800, width });
    await page.goto(console.url);
    const run = page
      .locator(".overview-attention")
      .getByRole("link", { name: /sandbox\/reindex-failed/u });
    await follow(page, run);
    await expect(page.getByText("Technical details")).toBeVisible();
    await back(page, run);
  });
  test(`Apps to pod diagnostics and back at ${width}`, async ({
    console,
    page,
  }) => {
    await page.setViewportSize({ height: 800, width });
    await page.goto(`${console.url}/workloads?state=filter%3Dcrashy`);
    const app = page
      .locator('a[href^="/workloads/sandbox/Job/crashy"]:visible')
      .first();
    await follow(page, app);
    const pod = page.getByRole("link", { exact: true, name: "crashy" });
    await follow(page, pod);
    await expect(
      page.getByRole("region", { name: "Diagnostics" })
    ).toContainText("CrashLoopBackOff");
    await back(page, pod);
    await back(page, app);
    await expect(
      page.getByRole("textbox", { name: "Search workloads" })
    ).toHaveValue("crashy");
  });
  test(`Network to service and back at ${width}`, async ({ console, page }) => {
    await page.setViewportSize({ height: 800, width });
    await page.goto(`${console.url}/services`);
    const service = page
      .getByRole("region", { name: "Incoming routes" })
      .getByRole("link", { exact: true, name: "agents/panel" })
      .first();
    await follow(page, service);
    await expect(
      page.getByText("Matching instances", { exact: true })
    ).toBeVisible();
    await back(page, service);
  });
}
