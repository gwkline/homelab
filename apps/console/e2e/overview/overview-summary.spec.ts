import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("compute use names the busiest machine for each metric", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const compute = page.locator(".history-card");
  await expect(
    compute.getByRole("link", { name: /^Busiest now: .+ · \d+%$/u })
  ).toHaveCount(2);
  await compute
    .getByRole("link", { name: /^Busiest now/u })
    .first()
    .click();
  await expect(page).toHaveURL(/\/machines\/.+/u);
});

test("actionable evidence stays ahead of counts while slower feeds arrive", async ({
  console,
  page,
}) => {
  const release: (() => void)[] = [];
  await page.routeWebSocket(/\/rpc(?:\/workloads|\/jobs)?$/u, (socket) => {
    const upstream = socket.connectToServer();
    const held: (string | Buffer)[] = [];
    let open = false;
    upstream.onMessage((frame) => {
      if (open) {
        socket.send(frame);
      } else {
        held.push(frame);
      }
    });
    release.push(() => {
      open = true;
      for (const frame of held) {
        socket.send(frame);
      }
    });
  });
  await page.goto(console.url);
  const first = page.locator(".overview-section-stack > :first-child");
  await expect(page.locator(".overview-summary")).toContainText(
    "Waiting for updates"
  );
  await expect(page.locator(".overview-attention")).toContainText(
    "Waiting for updates"
  );
  await expect(first).toHaveClass("overview-attention");
  for (const send of release) {
    send();
  }
  await expect(page.locator(".overview-attention")).toContainText("agent-3");
  await expect(page.locator(".overview-summary")).not.toContainText(
    "Waiting for updates"
  );
  await expect(
    page.locator(".history-card").getByRole("link", { name: /^Busiest now/u })
  ).toHaveCount(2);
  await expect(first).toHaveClass("overview-attention");
});

test("a denied source reports no access instead of a count", async ({
  jobsDeniedConsole,
  page,
}) => {
  await page.goto(jobsDeniedConsole.url);
  const tile = page.getByRole("link", { name: /^Automations —/u });
  await expect(tile).toContainText("No access");
  await expect(tile).toHaveAttribute("data-attention", "false");
});

test("a denied sibling watch leaves live sources current", async ({
  deniedConsole,
  page,
}) => {
  await page.goto(deniedConsole.url);
  const tile = page.getByRole("link", { name: /^Apps \d+ of/u });
  await expect(tile).toContainText("1 of 3");
  await expect(tile).not.toContainText("Updates paused");
});

test("the Apps tile opens only the apps to check", async ({
  console,
  page,
}) => {
  await page.goto(console.url);
  const tile = page.getByRole("link", { name: /^Apps \d+ of/u });
  await expect(tile).toContainText("2 to check");
  await tile.click();
  await expect(page).toHaveURL(/attention%3Donly/u);
  await expect(page.locator("#main")).toContainText("Knowledge Ingest");
  await expect(page.locator("#main")).toContainText("Knowledge Embedder");
  const apps = page.getByRole("list", { exact: true, name: "Apps" });
  await expect(
    apps.getByRole("link", { exact: true, name: "crashy" })
  ).toBeVisible();
  await expect(
    apps.getByRole("link", { exact: true, name: "Hermes" })
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Remove filter Status Needs attention" })
    .click();
  await expect(page).not.toHaveURL(/attention/u);
});
