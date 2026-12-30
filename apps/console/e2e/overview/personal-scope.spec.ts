import { rmSync, writeFileSync } from "node:fs";

import { expect } from "playwright/test";
import type { Page } from "playwright/test";

import { emptyOverviewEvidence } from "../../server/src/overview-evidence-rpc.ts";
import { startConsole, test } from "../parity/harness.ts";

const publish = (
  files: { readonly fleet: string; readonly overview: string },
  tag: "legacy" | "personal"
) => {
  const at = new Date().toISOString();
  const coverage =
    tag === "personal"
      ? {
          coverage: {
            observedAt: at,
            scope: "personal",
            workloads: [
              {
                desired: 1,
                name: "hermes",
                namespace: "agents",
                observedAt: at,
                ready: 1,
                state: "ready",
              },
              {
                desired: null,
                name: "t3code",
                namespace: "agents",
                observedAt: null,
                ready: null,
                state: "unknown",
              },
            ],
          },
        }
      : {};
  writeFileSync(
    files.overview,
    JSON.stringify({ ...emptyOverviewEvidence(at), ...coverage })
  );
  writeFileSync(
    files.fleet,
    JSON.stringify({
      generatedAt: at,
      hosts: [],
      maxAgeSeconds: 900,
      schemaVersion: "1",
      ...coverage,
    })
  );
};

const fits = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0);

for (const width of [390, 1440]) {
  test(`personal scope at ${width}px: legacy rejected, slow and failed requests recover`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    const files = {
      fleet: info.outputPath("fleet.json"),
      overview: info.outputPath("overview.json"),
    };
    const server = await startConsole(
      false,
      undefined,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      "available",
      false,
      files.fleet,
      {
        CONSOLE_OVERVIEW_EVIDENCE_PATH: files.overview,
        CONSOLE_PERSONAL_EVIDENCE_ONLY: "true",
      }
    );
    let socket: "open" | "refused" | "slow" = "open";
    const held: (() => void)[] = [];
    await page.routeWebSocket(/./u, (client) => {
      if (socket === "refused") {
        void client.close();
        return;
      }
      const upstream = client.connectToServer();
      upstream.onMessage((message) => {
        if (socket === "slow") {
          held.push(() => client.send(message));
        } else {
          client.send(message);
        }
      });
    });
    const coverage = page.getByRole("region", { name: "Personal coverage" });
    const shot = (name: string) =>
      page.screenshot({
        fullPage: true,
        path: info.outputPath(`${name}-${width}.png`),
      });
    const readsPersonal = async (name: string, path: string) => {
      socket = "slow";
      await page.goto(`${server.url}${path}`);
      await expect(coverage).toHaveCount(0);
      await shot(`${name}-slow`);
      socket = "open";
      for (const release of held.splice(0)) {
        release();
      }
      await expect(coverage).toBeVisible();
      await expect(coverage).toContainText("Maintenance safety is unknown");
      await expect(coverage).toContainText("agents/hermes");
      await expect(coverage).toContainText("Unknown");
      await fits(page);
      await shot(`${name}-personal`);
    };
    // slop: the Playwright child-process adapter must close on assertion failure.
    try {
      await page.setViewportSize({ height: 900, width });

      publish(files, "legacy");
      await page.goto(`${server.url}/machines`);
      await expect(
        page.getByText("Fleet snapshot has an invalid format")
      ).toBeVisible();
      await expect(coverage).toHaveCount(0);
      await shot("machines-legacy");
      await page.goto(server.url);
      await expect(
        page.getByRole("heading", { name: "Data provenance" })
      ).toBeVisible();
      await expect(coverage).toHaveCount(0);
      await shot("overview-legacy");

      publish(files, "personal");
      await readsPersonal("machines", "/machines");
      await readsPersonal("overview", "/");

      socket = "refused";
      await page.goto(`${server.url}/machines`);
      await expect(coverage).toHaveCount(0);
      await shot("machines-refused");
      socket = "open";
      // The fleet query retries on its refetch interval, without a reload.
      await expect(coverage).toBeVisible({ timeout: 40_000 });
      await shot("machines-retried");

      rmSync(files.fleet);
      await page.reload();
      await expect(
        page.getByText("Fleet snapshot could not be read")
      ).toBeVisible();
      await expect(coverage).toHaveCount(0);
      await shot("machines-unreadable");
      publish(files, "personal");
      await page.reload();
      await expect(coverage).toBeVisible();
      await expect(
        page.getByText("Fleet snapshot covers personal workloads only")
      ).toBeVisible();
      await fits(page);
    } finally {
      await server.close();
    }
  });
}
