import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";
import { sync, synthetic } from "./credential-sync-frames.ts";

export const invalidFrameJourneys = () => {
  for (const [name, frame] of [
    ["stale", sync({ lastUpdatedAt: "2020-01-01T00:00:00.000Z" })],
    ["undated", sync({ lastUpdatedAt: null })],
    ["impossible", sync({ lastUpdatedAt: "2026-02-30T00:00:00.000Z" })],
    ["negative", { ...sync({ failing: -1, unknown: -1 }), reasons: [] }],
  ] as const) {
    test(`a ${name} live frame is not an all-clear`, async ({
      console,
      page,
    }, testInfo) => {
      test.setTimeout(90_000);
      const watch = await synthetic(page, sync({ failing: 3 }));
      const allClear = page.getByText(
        "No credential sync failures at the last check."
      );
      const incident = page.getByRole("region", {
        name: "Credential sync failing",
      });

      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(incident).toBeVisible();
      watch(frame);
      await expect(
        name === "stale"
          ? page.getByText(/^Credential sync updates paused/u)
          : incident.getByText("Last known counts, not current.")
      ).toBeVisible({ timeout: 20_000 });
      await expect(allClear).toHaveCount(0);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath(`issues-${name}.png`),
      });
      watch(sync());
      await watch.drop();
      watch.restore();
      await expect(allClear).toBeVisible({ timeout: 40_000 });

      await page.goto(console.url);
      const source = page
        .getByRole("listitem", { includeHidden: true })
        .filter({ hasText: "Credential sync" });
      await expect(source).toContainText("Live");
      watch(frame);
      await expect(source).not.toContainText("Live", { timeout: 20_000 });
    });
  }
  test("a quiet page stops reading as current at the freshness limit", async ({
    console,
    page,
  }) => {
    await page.clock.install();
    await synthetic(page, sync());
    const allClear = page.getByText(
      "No credential sync failures at the last check."
    );
    await page.goto(`${console.url}/issues?selected=credential-sync`);
    await expect(allClear).toBeVisible();
    await page.clock.fastForward("01:31:00");
    await expect(
      page.getByText(/^Credential sync updates paused/u)
    ).toBeVisible();
    await expect(allClear).toHaveCount(0);
  });

  test("a quiet Overview stops reading as live at the freshness limit", async ({
    console,
    page,
  }) => {
    await page.clock.install();
    await synthetic(page, sync());
    await page.goto(console.url);
    const source = page
      .getByRole("listitem", { includeHidden: true })
      .filter({ hasText: "Credential sync" });
    await expect(source).toContainText("Live");
    await page.clock.fastForward("01:31:00");
    await expect(source).not.toContainText("Live");
  });

  test("a live watch that is then refused loses its all-clear", async ({
    console,
    page,
  }) => {
    const watch = await synthetic(page, sync());
    const allClear = page.getByText(
      "No credential sync failures at the last check."
    );
    await page.goto(`${console.url}/issues?selected=credential-sync`);
    await expect(allClear).toBeVisible();
    watch(sync({ status: "permission-denied" }));
    await expect(
      page.getByText(/^No access to credential sync data/u)
    ).toBeVisible();
    await expect(allClear).toHaveCount(0);
  });

  test("a quiet page follows wall-clock jumps", async ({ console, page }) => {
    await page.clock.install();
    const minute = 60 * 1000;
    const written = new Date();
    written.setTime(written.getTime() - 89 * minute);
    await synthetic(page, sync({ lastUpdatedAt: written.toISOString() }));
    const allClear = page.getByText(
      "No credential sync failures at the last check."
    );
    await page.goto(`${console.url}/issues?selected=credential-sync`);
    await expect(allClear).toBeVisible();
    // Moves the wall clock without firing a timer, then lets 6 seconds pass.
    const jumpTo = async (age: number) => {
      await page.clock.setSystemTime(written.getTime() + age * minute);
      await page.clock.runFor("00:06");
    };
    await jumpTo(91);
    await expect(
      page.getByText(/^Credential sync updates paused/u)
    ).toBeVisible();
    await expect(allClear).toHaveCount(0);
    await jumpTo(31);
    await expect(allClear).toBeVisible();
    // Past the minute the first reading had left. Fast-forwarding fires the
    // socket's heartbeat once, so it cannot time out unanswered.
    await page.clock.fastForward("02:00");
    await expect(allClear).toBeVisible();
  });

  // The server's side of an expired version, a refused watch and a row known
  // only by uid, as frames.
  for (const [name, interruption, notice] of [
    [
      "reconnecting",
      sync({ status: "reconnecting" }),
      /^Credential sync updates paused/u,
    ],
    [
      "denied",
      sync({ status: "permission-denied" }),
      /^No access to credential sync data/u,
    ],
    ["unreported", sync({ observed: 30, unknown: 1 }), null],
  ] as const) {
    test(`a ${name} watch clears cleanly on recovery`, async ({
      console,
      page,
    }) => {
      const watch = await synthetic(page, interruption);
      const allClear = page.getByText(
        "No credential sync failures at the last check."
      );
      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(
        notice === null
          ? page.getByRole("region", { name: /Credential sync/u })
          : page.getByText(notice)
      ).toBeVisible();
      await expect(allClear).toHaveCount(0);
      watch(sync());
      await watch.drop();
      watch.restore();
      await expect(allClear).toBeVisible({ timeout: 40_000 });
    });
  }
};
