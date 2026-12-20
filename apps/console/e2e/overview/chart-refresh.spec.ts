import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Storage map refreshes in place and opens history from a tile", async ({
  console,
  page,
}) => {
  await page.clock.install();
  let snapshots = 0;
  await page.routeWebSocket("**/rpc", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) => {
      if (typeof frame === "string" && frame.includes('"volumes":[')) {
        snapshots += 1;
        if (snapshots > 1) {
          socket.send(
            frame.replaceAll(String(68 * 1024 ** 3), String(48 * 1024 ** 3))
          );
          return;
        }
      }
      socket.send(frame);
    });
  });
  await page.goto(`${console.url}/storage?range=6h`);
  const map = page.getByRole("region", { name: "Space by app volume" });
  const item = map.getByRole("link", { name: /console-data/u });
  await expect(item).toContainText("68.0 GiB");
  await page.clock.fastForward(31_000);
  await expect(item).toContainText("48.0 GiB");
  await item.locator(".space-tile").click();
  await expect(
    page.getByRole("heading", { name: "agents/console-data" })
  ).toBeVisible();
  await expect(page).toHaveURL(/range=6h/u);
});

for (const { route, queries } of [
  { queries: ["GetMachineLoad"], route: "/machines/server" },
  {
    queries: ["GetVolumeHistory", "GetStorageTrends"],
    route: "/storage?namespace=database&claim=pg-primary&range=6h",
  },
]) {
  test(`Refreshes visible charts on ${route}`, async ({ console, page }) => {
    await page.clock.install();
    const requests: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        requests.push(payload.toString());
      })
    );
    const counts = () =>
      queries.map(
        (query) => requests.filter((frame) => frame.includes(query)).length
      );
    await page.goto(console.url + route);
    await expect.poll(counts).toEqual(queries.map(() => 1));
    await page
      .getByRole("heading", {
        exact: true,
        name: route.startsWith("/storage") ? "database/pg-primary" : "server",
      })
      .first()
      .waitFor();
    await page.clock.fastForward(61_000);
    await expect.poll(counts).toEqual(queries.map(() => 2));
  });
}
