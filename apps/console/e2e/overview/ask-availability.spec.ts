import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Chat reports discovery uncertainty without hiding the model", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/ask", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"homelabStatus":"listed"',
              '"homelabStatus":"unreachable"'
            )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/ask`);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Homelab chat availability unknown" })
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Chat model" })
  ).toContainText("Qwen 3 8B · Homelab");
});
