import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const copy = {
  backupFailed: false,
  drillFailed: false,
  outcomes: [true, true, true, true, true, true, true],
  overdue: false,
  point: 1_797_000_000,
  retest: false,
  tested: 1_796_000_000,
};
for (const width of [320, 390, 1280, 1920]) {
  for (const theme of ["dark", "light"]) {
    for (const failed of [false, true]) {
      test(`Recovery ${failed ? "failure" : "current"} in ${theme} at ${width}`, async ({
        console,
        page,
      }, info) => {
        const offsite = failed
          ? {
              ...copy,
              backupFailed: true,
              outcomes: [true, false, true, true, false],
              tested: null,
            }
          : copy;
        const recovery = { local: copy, offsite, state: "reported" };
        await page.setViewportSize({ height: 900, width });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.route("**/api/photos/capacity", (route) =>
          route.fulfill({ json: { recovery, state: "unknown" } })
        );
        await page.goto(console.url);
        const shell = page.locator(".shell");
        if ((await shell.getAttribute("data-theme")) !== theme) {
          await page.getByRole("button", { name: /theme/iu }).click();
        }
        await expect(shell).toHaveAttribute("data-theme", theme);
        const panel = page.getByRole("region", { name: "Photos recovery" });
        await expect(panel).toContainText("Restore passed");
        await expect(panel.getByRole("img")).toHaveCount(2);
        if (failed) {
          await expect(
            page
              .locator(".overview-attention")
              .getByRole("link", { name: /Offsite backup.*Backup failed/u })
          ).toHaveAttribute("href", /#recovery-heading$/u);
          await expect(panel).toContainText("Restore untested");
          await expect(
            panel.getByRole("img", { name: /Failed$/u })
          ).toHaveCount(1);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width);
        await panel.screenshot({
          path: info.outputPath(`${theme}-${width}-${String(failed)}.png`),
        });
      });
    }
  }
}

for (const width of [320, 390, 1280, 1920]) {
  for (const theme of ["dark", "light"]) {
    for (const outage of [false, true]) {
      test(`Photos overview ${outage ? "outage" : "healthy"} in ${theme} at ${width}`, async ({
        console,
        page,
      }, info) => {
        await page.setViewportSize({ height: 1000, width });
        await page.emulateMedia({ reducedMotion: "reduce" });
        const deployments = ["immich-server", "immich-db", "immich-cache"].map(
          (name) => ({
            conditions: [],
            created: "2026-01-01T00:00:00Z",
            desiredReplicas: 1,
            generation: 1,
            name,
            namespace: "photos",
            observedGeneration: 1,
            readyReplicas: outage && name === "immich-db" ? 0 : 1,
            strategy: "Recreate",
          })
        );
        await page.routeWebSocket("**/rpc/workloads", (socket) => {
          const upstream = socket.connectToServer();
          upstream.onMessage((frame) =>
            socket.send(
              typeof frame === "string"
                ? frame.replaceAll(
                    '"deployments":[{',
                    `"deployments":[${JSON.stringify(deployments).slice(1, -1)},{`
                  )
                : frame
            )
          );
        });
        await page.route("**/api/photos/capacity", (route) =>
          route.fulfill({
            json: {
              availableBytes: 1024 ** 4 / 2,
              capacityBytes: 1024 ** 4,
              observedAt: copy.point,
              recovery: { local: copy, offsite: copy, state: "reported" },
              state: "available",
              tailnet: "fixture",
            },
          })
        );
        await page.goto(console.url);
        const shell = page.locator(".shell");
        if ((await shell.getAttribute("data-theme")) !== theme) {
          await page.getByRole("button", { name: /theme/iu }).click();
        }
        await expect(shell).toHaveAttribute("data-theme", theme);
        const panel = page.getByRole("region", { exact: true, name: "Photos" });
        await expect(panel).toContainText(
          outage ? "Photo database is not ready" : "Photos services ready"
        );
        const target = panel.getByRole("link", { name: "View app" });
        if (outage) {
          await expect(page.locator(".overview-attention")).toContainText(
            "photos/immich-db"
          );
          await expect(target).toHaveAttribute(
            "href",
            "/workloads/photos/Deployment/immich-db"
          );
        } else {
          await expect(target).toHaveCount(0);
        }
        await expect(
          page.getByRole("region", { name: "Photos recovery" })
        ).toContainText("Restore passed");
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width);
        await page.screenshot({
          fullPage: true,
          path: info.outputPath(
            `${theme}-${width}-${outage ? "outage" : "healthy"}.png`
          ),
        });
      });
    }
  }
}
