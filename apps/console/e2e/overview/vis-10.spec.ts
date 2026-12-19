import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("VIS-10 reduced motion removes shared transitions while controls still change state", async ({
  console,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${console.url}/gallery`);
  await expect(page.locator("main .button").first()).toBeVisible();
  await expect(page.locator(".select-trigger").first()).toBeVisible();
  const motion = await page.evaluate(() => {
    const selectors = ["main .button", ".tab", ".select-trigger"];
    return selectors.map((selector) => {
      const element = document.querySelector(selector);
      return element === null
        ? null
        : getComputedStyle(element)
            .transitionDuration.split(",")
            .map((value) => value.trim());
    });
  });
  expect(
    motion.every(
      (durations) =>
        durations !== null && durations.every((duration) => duration === "0s")
    ),
    JSON.stringify(motion)
  ).toBe(true);
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(
    page.getByRole("button", { name: "Switch to light theme" })
  ).toBeVisible();
});
