import { expect } from "playwright/test";
import type { WebSocketRoute } from "playwright/test";

import { test } from "../parity/harness.ts";
import { sync, synthetic } from "./credential-sync-frames.ts";
import { invalidFrameJourneys } from "./credential-sync-invalid.ts";

for (const [device, viewport] of [
  ["mobile", { height: 844, width: 390 }],
  ["desktop", { height: 900, width: 1440 }],
] as const) {
  test.describe(`credential sync at ${device} width`, () => {
    test.use({ viewport });

    test("one incident beside a pod incident, through recovery", async ({
      console,
      page,
    }, testInfo) => {
      const publish = await synthetic(page, sync({ failing: 29 }));
      await page.goto(console.url);
      const overview = page.getByRole("link", {
        name: /Credential sync failing/u,
      });
      await expect(overview).toHaveCount(1);
      await expect(overview).toContainText(
        "29 of 29 ExternalSecrets failing to sync · Controller 1 of 1 ready"
      );
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("overview.png"),
      });
      await overview.click();
      await expect(page).toHaveURL(/\/issues\?selected=credential-sync$/u);
      const inspector = page.getByRole("region", {
        name: "Credential sync failing",
      });
      await expect(inspector).toContainText("Sync controllerController 1 of 1");
      await expect(inspector).toContainText("Safe next check");
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("issues.png"),
      });
      const width = await page.evaluate(() => document.body.scrollWidth);
      expect(width).toBeLessThanOrEqual(viewport.width);

      publish(sync({ failing: 3 }));
      await expect(inspector).toContainText("3 of 29 ExternalSecrets");
      publish(sync({ failing: 3, status: "reconnecting" }));
      await expect(inspector).toContainText("Last known counts, not current.");
      await expect(inspector).toContainText("3 of 29 ExternalSecrets");
      publish(sync());
      await expect(
        page.getByText("No credential sync failures at the last check.")
      ).toBeVisible();
      await expect(inspector).toHaveCount(0);
      await expect(page.locator(".credential-row")).toHaveCount(0);
      await expect(
        page.locator(".issues-row").filter({ hasText: "crashy" })
      ).toBeVisible();
    });

    for (const [name, data, message] of [
      [
        "denied",
        { lastUpdatedAt: null, observed: 0, status: "permission-denied" },
        "No access to credential sync data",
      ],
      ["unknown", { unknown: 29 }, "Credential sync status unknown"],
      [
        "unconfirmed",
        { observed: 3, status: "reconnecting" },
        "Credential sync updates paused",
      ],
    ] as const) {
      test(`${name} evidence is not reported as healthy`, async ({
        console,
        page,
      }, testInfo) => {
        await synthetic(page, sync(data));
        await page.goto(`${console.url}/issues?selected=credential-sync`);
        await expect(
          page.getByText(message).filter({ visible: true }).first()
        ).toBeVisible();
        await expect(
          page.getByText("No credential sync failures at the last check.")
        ).toHaveCount(0);
        await page.screenshot({
          fullPage: true,
          path: testInfo.outputPath(`issues-${name}.png`),
        });
      });
    }

    test("slow and failed requests never read as current, then recover on retry", async ({
      console,
      page,
    }, testInfo) => {
      test.setTimeout(90_000);
      let mode: "open" | "refused" | "slow" = "slow";
      const held: (() => void)[] = [];
      const sockets: WebSocketRoute[] = [];
      let refused = 0;
      await page.routeWebSocket("**/rpc/external-secrets", async (socket) => {
        if (mode === "refused") {
          refused += 1;
          await socket.close();
          return;
        }
        const server = socket.connectToServer();
        sockets.push(socket);
        server.onMessage((message) => {
          if (mode === "slow") {
            held.push(() => socket.send(message));
          } else {
            socket.send(message);
          }
        });
      });
      const shot = (name: string) =>
        page.screenshot({
          fullPage: true,
          path: testInfo.outputPath(`${name}.png`),
        });
      const fits = async () => {
        const width = await page.evaluate(() => document.body.scrollWidth);
        expect(width).toBeLessThanOrEqual(viewport.width);
      };
      const overview = page.getByRole("link", {
        name: /Credential sync failing/u,
      });
      const inspector = page.getByRole("region", {
        name: "Credential sync failing",
      });
      const healthy = page.getByText(
        /No problems reported|No credential sync failures/u
      );

      await page.goto(console.url);
      await expect.poll(() => held.length).toBeGreaterThan(0);
      await expect(
        page.getByText(/(?:item needs|items need) attention/u).first()
      ).toBeVisible();
      await expect(overview).toHaveCount(0);
      await expect(healthy).toHaveCount(0);
      await shot("overview-slow");
      mode = "open";
      for (const release of held.splice(0)) {
        release();
      }
      await expect(overview).toContainText(
        "1 of 2 ExternalSecrets failing to sync"
      );
      await overview.click();
      await expect(inspector).toContainText("1 of 2 ExternalSecrets");
      await expect(inspector).not.toContainText("Last known counts");

      mode = "refused";
      await Promise.all(sockets.splice(0).map((socket) => socket.close()));
      await expect(inspector).toContainText("Last known counts, not current.", {
        timeout: 20_000,
      });
      await expect(inspector).toContainText("1 of 2 ExternalSecrets");
      await expect(healthy).toHaveCount(0);
      await fits();
      await shot("issues-failed");
      await expect.poll(() => refused).toBeGreaterThan(0);
      mode = "open";
      await expect(inspector).not.toContainText("Last known counts", {
        timeout: 40_000,
      });
      await shot("issues-retried");

      mode = "refused";
      await page.reload();
      await expect(
        page
          .getByText(/Checking credential sync|Credential sync data is/u)
          .filter({ visible: true })
          .first()
      ).toBeVisible();
      await expect(inspector).toHaveCount(0);
      await expect(healthy).toHaveCount(0);
      await fits();
      await shot("issues-unreachable");
      mode = "open";
      await expect(inspector).toContainText("1 of 2 ExternalSecrets", {
        timeout: 40_000,
      });
    });

    test("a dropped healthy watch is not an all-clear", async ({
      console,
      page,
    }, testInfo) => {
      test.setTimeout(90_000);
      const watch = await synthetic(page, sync());
      const allClear = page.getByText(
        "No credential sync failures at the last check."
      );

      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(allClear).toBeVisible();
      await watch.drop();
      await expect(
        page.getByText(/Credential sync updates paused/u)
      ).toBeVisible({ timeout: 20_000 });
      await expect(allClear).toHaveCount(0);
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("issues-healthy-dropped.png"),
      });
      watch.restore();
      await expect(allClear).toBeVisible({ timeout: 40_000 });

      await page.goto(console.url);
      await expect(
        page.getByText(/(?:item needs|items need) attention/u).first()
      ).toBeVisible();
      const source = page
        .getByRole("listitem", { includeHidden: true })
        .filter({ hasText: "Credential sync" });
      await expect(source).toContainText("Live");
      await watch.drop();
      await expect(source).toContainText(/paused/iu, { timeout: 20_000 });
      await expect(source).not.toContainText("Live");
      await page.screenshot({
        fullPage: true,
        path: testInfo.outputPath("overview-healthy-dropped.png"),
      });
      watch.restore();
      await expect(source).toContainText("Live", { timeout: 40_000 });

      const incident = page.getByRole("link", {
        name: /Credential sync failing/u,
      });
      watch(sync({ failing: 3 }));
      await expect(incident).toContainText("3 of 29");
      await expect(incident).not.toContainText("Last known");
      await watch.drop();
      await expect(incident).toContainText("Last known", { timeout: 20_000 });
      watch.restore();
      await expect(incident).not.toContainText("Last known", {
        timeout: 40_000,
      });
    });

    test("the incident carries counts and no resource names", async ({
      console,
      page,
    }) => {
      const sent: string[] = [];
      const received: string[] = [];
      const logged: string[] = [];
      page.on("console", (message) => logged.push(message.text()));
      page.on("websocket", (socket) => {
        if (socket.url().endsWith("/rpc/external-secrets")) {
          socket.on("framesent", ({ payload }) => sent.push(String(payload)));
          socket.on("framereceived", ({ payload }) =>
            received.push(String(payload))
          );
        }
      });
      const names = /samples-api|samples-worker|onepassword|fixture-external/u;
      await page.goto(console.url);
      await page
        .getByRole("link", { name: /Credential sync failing/u })
        .click();
      await expect(
        page.getByRole("region", { name: "Credential sync failing" })
      ).toContainText("1 of 2 ExternalSecrets");
      await page.getByText("Technical details").click();
      expect(sent.join("")).toContain("WatchCredentialSync");
      expect(sent.join("")).not.toContain("WatchExternalSecrets");
      expect(received.join("")).toContain("SecretSyncedError");
      expect(received.join("")).not.toMatch(names);
      expect(await page.locator("body").innerHTML()).not.toMatch(names);
      expect(logged.join("\n")).not.toMatch(names);
    });

    invalidFrameJourneys();

    test("healthy sync raises no incident", async ({ console, page }) => {
      await synthetic(page, sync());
      await page.goto(`${console.url}/issues?selected=credential-sync`);
      await expect(
        page.getByText("No credential sync failures at the last check.")
      ).toBeVisible();
      await page.goto(console.url);
      await expect(
        page.getByText(/(?:item needs|items need) attention/u).first()
      ).toBeVisible();
      await expect(page.getByText(/Credential sync failing/u)).toHaveCount(0);
    });
  });
}
