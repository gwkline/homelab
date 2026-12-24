import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("uptime links only to observed fixture apps and keeps keyboard focus in history", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/uptime`);
  const daemon = page.locator(".uptime-service").filter({
    has: page.getByRole("heading", { name: "node-exporter" }),
  });
  await expect(daemon.getByText("Outage", { exact: true })).toBeVisible();
  await expect(daemon.getByRole("link")).toHaveCount(0);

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
  await checkApp("knowledge-retrieval");
  await checkApp("knowledge-embedder");
  await checkApp("knowledge-ingest");
  await checkApp("hermes");
  await checkApp("victoriametrics");
});
