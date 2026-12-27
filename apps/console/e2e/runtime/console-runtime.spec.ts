import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { expect, test } from "playwright/test";

import { expectJobsInventoryState } from "../overview/jobs-inventory-assertions.ts";
import { settings } from "./main.ts";
import { watchFixture } from "./manifests.ts";

const { baseUrl, fixtureImage, login, nodeName, postRestart, readyFile } =
  settings;
const driver = "node apps/console/e2e/runtime/main.ts";

test("an anonymous caller cannot upgrade the RPC websocket", async () => {
  test.skip(baseUrl === "", `run ${driver} to provide Kind Console`);
  const request = httpRequest(`${baseUrl}/rpc`, {
    headers: {
      Connection: "Upgrade",
      "Sec-WebSocket-Key": Buffer.from("console-test-123").toString("base64"),
      "Sec-WebSocket-Version": "13",
      Upgrade: "websocket",
    },
  });
  const responsePromise = once(request, "response").then(([response]) => {
    response.resume();
    return response.statusCode ?? 0;
  });
  const upgradePromise = once(request, "upgrade").then(([response, socket]) => {
    socket.destroy();
    return response.statusCode;
  });
  request.end();
  const status = await Promise.race([responsePromise, upgradePromise]);

  expect(status).toBe(403);
});

test("tailnet-authenticated browser reads projected Machines and Services", async ({
  page,
}) => {
  test.skip(
    baseUrl === "" || login === "",
    `run ${driver} to provide Kind Console auth`
  );
  await page.setExtraHTTPHeaders({ "tailscale-user-login": login });
  await page.goto(`${baseUrl}/machines`);
  const machines = page.getByRole("table", {
    name: "Machines in this cluster",
  });
  await expect(machines).toBeVisible();
  const firstNodeLink = machines.getByRole("link").first();
  await expect(firstNodeLink).toBeVisible();
  const nodeText = await firstNodeLink.textContent();
  const machineName = nodeText?.trim() ?? "";
  expect(machineName).not.toBe("");
  await firstNodeLink.click();
  await expect(
    page.getByRole("heading", { exact: true, name: machineName })
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Pods on this machine" })
  ).toBeVisible();

  await page.goto(`${baseUrl}/services`);
  const services = page.getByRole("table", { name: "Services" });
  await expect(services).toBeVisible();
  const kubernetes = services.getByRole("row", {
    name: /kubernetes default ClusterIP/u,
  });
  await expect(kubernetes).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    /apiVersion|metadata|resourceVersion/u
  );
  await expect(page.locator("body")).not.toContainText(
    /secret data|bearer token/iu
  );

  await page.goto(`${baseUrl}/services/default/kubernetes`);
  await expect(page.locator(".service-facts").first()).toContainText("443/TCP");

  await page.goto(`${baseUrl}/jobs`);
  await expectJobsInventoryState(page, "live", "live");
  await expect(page.locator("body")).not.toContainText(
    /jobTemplate|env:|serviceAccountName|metadata:/u
  );
});

test("a fresh authenticated watch receives a pod created after subscription", async ({
  page,
}) => {
  test.skip(
    !postRestart ||
      baseUrl === "" ||
      login === "" ||
      fixtureImage === "" ||
      nodeName === "" ||
      readyFile === "",
    `run ${driver} to check the restarted Console watch`
  );
  await page.setExtraHTTPHeaders({ "tailscale-user-login": login });
  await page.goto(`${baseUrl}/machines/${encodeURIComponent(nodeName)}`);
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: nodeName })
  ).toBeVisible();
  await page.getByRole("button", { exact: true, name: "Panel" }).click();
  const pods = page.getByRole("region", { name: "Pods on this machine" });
  await expect(pods).toBeVisible();
  const fixtureTable = pods.getByRole("table", {
    name: "Pods in namespace agents",
  });
  const fixtureRow = fixtureTable
    .getByRole("row")
    .filter({ hasText: watchFixture });
  await expect(fixtureRow).toHaveCount(0);

  writeFileSync(readyFile, "ready\n");
  await expect(fixtureRow).toHaveCount(1);
});
