import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const observedAt = 1_797_000_000;
const capacityBytes = 1024 ** 4;
const fixtures = [
  {
    availableBytes: capacityBytes / 2,
    capacityBytes,
    observedAt,
    state: "available",
  },
  {
    availableBytes: capacityBytes / 8,
    capacityBytes,
    observedAt,
    state: "pressure",
  },
  { observedAt, state: "stale" },
  { state: "unknown" },
];

for (const width of [320, 390, 1280, 1920]) {
  for (const theme of ["light", "dark"]) {
    for (const data of fixtures) {
      test(`Photos ${data.state} in ${theme} at ${width}`, async ({
        console,
        page,
      }, info) => {
        await page.setViewportSize({ height: 900, width });
        await page.emulateMedia({ reducedMotion: "reduce" });
        const panel = page.getByRole("region", { exact: true, name: "Photos" });
        await page.route(
          "**/api/photos/capacity",
          (route) => route.fulfill({ json: { ...data, tailnet: "fixture" } }),
          { times: 1 }
        );
        await page.goto(console.url);
        const shell = page.locator(".shell");
        if ((await shell.getAttribute("data-theme")) !== theme) {
          await page.getByRole("button", { name: /theme/iu }).click();
        }
        await expect(shell).toHaveAttribute("data-theme", theme);
        await expect(panel).toHaveAttribute("data-state", data.state);
        await expect(
          panel.getByRole("link", { name: "Open Immich" })
        ).toHaveAttribute(
          "href",
          ["https://photos", "fixture", "ts", "net/"].join(".")
        );
        await expect(panel).toContainText("Service status unknown");
        if (data.state === "pressure") {
          await expect(
            page
              .locator(".overview-attention")
              .getByRole("link", { name: /Media disk.*Pause imports/u })
          ).toHaveAttribute("href", /#photos-heading$/u);
        } else if (data.state === "available") {
          await expect(panel).toContainText("512.0 GiB free");
          await expect(panel.locator(".capacity-fill")).not.toHaveCSS(
            "background-color",
            "rgba(0, 0, 0, 0)"
          );
        } else {
          await expect(panel.locator(".capacity-track")).toHaveCount(0);
          await expect(panel).toContainText("monitor");
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width);
        await panel.screenshot({
          path: info.outputPath(`${theme}-${width}-${data.state}.png`),
        });
      });
    }
  }
}

test("Overview hides Photos storage without owner access", async ({
  console,
  page,
}) => {
  const response = page.waitForResponse("**/api/photos/capacity");
  await page.goto(console.url);
  const denied = await response;
  expect(denied.status()).toBe(403);
  await expect(page.locator(".overview-attention")).toBeVisible();
  await expect(
    page.getByRole("region", { exact: true, name: "Photos" })
  ).toHaveCount(0);
});
