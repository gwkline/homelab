import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

interface FixtureClipboard {
  reject: boolean;
  values: string[];
}

declare global {
  interface Window {
    __fixtureClipboard: FixtureClipboard | string;
  }
}

const machineName = "node-".repeat(18);

test("FND-10 copies the exact long identifier by keyboard and reports clipboard denial", async ({
  console,
  page,
}) => {
  await page.addInitScript(() => {
    const clipboard: FixtureClipboard = {
      reject: false,
      values: [],
    };
    window.__fixtureClipboard = clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) => {
          if (clipboard.reject) {
            return Promise.reject(new Error("fixture clipboard denied"));
          }
          clipboard.values.push(value);
          return Promise.resolve();
        },
      },
    });
  });

  await page.setViewportSize({ height: 900, width: 320 });
  await page.goto(`${console.url}/gallery`);
  const section = page.getByRole("region", { name: "CopyButton" });
  const value = section.locator(".copyable-value");
  const button = value.getByRole("button", { name: "Copy namespace" });
  await expect(value.locator("code")).toHaveText(machineName);
  await button.focus();
  await page.keyboard.press("Enter");
  const copiedButton = value.getByRole("button", { name: "Copied" });
  await expect(copiedButton).toBeVisible();
  await expect(value.locator('[aria-live="polite"]')).toHaveAttribute(
    "aria-live",
    "polite"
  );
  await expect(value.locator('[aria-live="polite"]')).toContainText("Copied");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.__fixtureClipboard;
        return typeof state === "string" ? null : state.values;
      })
    )
    .toEqual([machineName]);
  await expect(copiedButton).toBeFocused();

  const rejectionConfigured = await page.evaluate(() => {
    const state = window.__fixtureClipboard;
    if (typeof state === "string") {
      return false;
    }
    state.reject = true;
    return true;
  });
  expect(rejectionConfigured).toBe(true);
  await copiedButton.click();
  await expect(
    value.getByRole("button", { name: "Copy failed" })
  ).toBeVisible();
  await expect(value.locator('[aria-live="polite"]')).toHaveAttribute(
    "aria-live",
    "polite"
  );
  await expect(value.locator('[aria-live="polite"]')).toContainText(
    "Copy failed"
  );
  const failedButton = value.getByRole("button", { name: "Copy failed" });
  await expect(failedButton).toBeFocused();

  const overflow = await page.evaluate(() => {
    const row = document.querySelector(".copyable-value");
    const code = document.querySelector(".copyable-value-text");
    return (
      row === null ||
      code === null ||
      row.getBoundingClientRect().right > innerWidth ||
      code.getBoundingClientRect().right > innerWidth
    );
  });
  expect(overflow).toBe(false);
});

test("FND-10 copies the machine identifier on its detail page", async ({
  console,
  page,
}) => {
  await page.addInitScript(() => {
    window.__fixtureClipboard = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) =>
          Promise.resolve().then(() => {
            window.__fixtureClipboard = value;
          }),
      },
    });
  });
  await page.goto(`${console.url}/machines/agent-2`);
  await page.getByText("Technical details", { exact: true }).press("Enter");
  const button = page.getByRole("button", {
    exact: true,
    name: "Copy Machine name",
  });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const copiedButton = page.getByRole("button", { name: "Copied" });
  const liveRegion = page
    .locator('[aria-live="polite"]')
    .filter({ has: copiedButton });
  await expect(liveRegion).toHaveAttribute("aria-live", "polite");
  await expect(liveRegion).toContainText("Copied");
  await expect
    .poll(() => page.evaluate(() => window.__fixtureClipboard))
    .toBe("agent-2");
  await expect(copiedButton).toBeFocused();
});
