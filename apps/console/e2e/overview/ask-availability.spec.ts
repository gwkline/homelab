import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("Chat reports unavailable inference without hiding the model", async ({
  console,
  page,
}) => {
  await page.routeWebSocket("**/rpc/ask", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"homelabHealth":"healthy"',
              '"homelabHealth":"unreachable"'
            )
          : frame
      )
    );
  });
  await page.goto(`${console.url}/ask`);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Homelab inference unavailable" })
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Chat model" })
  ).toContainText("Qwen 3 8B · Homelab");
});
