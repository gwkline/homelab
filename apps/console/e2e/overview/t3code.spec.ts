import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

test("a prompt opens a draft on the selected T3 Code runtime", async ({
  console,
  page,
}) => {
  const host = "t3code-desktop-0.tailtest.example";
  const draft = "Review #5 & report back 🧪\nKeep x+y as written.";
  const runtimeIngress = {
    ingress: {
      backends: [],
      created: "2026-01-01T00:00:00Z",
      hostname: host,
      hosts: [host],
      ingressClass: "tailscale",
      name: "t3code-desktop-0",
      namespace: "agents",
      tags: [],
    },
    routes: [],
  };
  await page.routeWebSocket("**/rpc/services", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"ingresses":[{',
              `"ingresses":[${JSON.stringify(runtimeIngress)},{`
            )
          : frame
      )
    );
  });
  const context = page.context();
  await context.route(`https://${host}/new?*`, (route) =>
    route.fulfill({ body: "T3 Code fixture destination" })
  );
  await page.goto(`${console.url}/t3code`);
  const prompt = page.getByRole("textbox", { name: "New thread prompt" });
  const launch = page.getByRole("link", {
    name: `Open draft in ${host} (new tab)`,
  });
  await expect(prompt).toBeEditable();
  await expect(launch).toHaveCount(0);
  await prompt.fill(" \n ");
  await expect(launch).toHaveCount(0);
  await prompt.fill("&".repeat(3000));
  await expect(prompt).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText(
    "This prompt is too long"
  );
  await expect(launch).toHaveCount(0);
  const overlongDraft = "x".repeat(8001);
  await prompt.fill(overlongDraft);
  await expect(prompt).toHaveValue(overlongDraft);
  await expect(prompt).toHaveAttribute("aria-invalid", "true");
  await expect(launch).toHaveCount(0);
  await prompt.fill(draft);
  await expect(prompt).not.toHaveAttribute("aria-invalid");
  await expect(
    page.getByRole("link", { name: `Open ${host} (new tab)` })
  ).toHaveAttribute("href", `https://${host}`);
  const popupPromise = page.waitForEvent("popup");
  await launch.click();
  const popup = await popupPromise;
  await expect(popup.getByText("T3 Code fixture destination")).toBeVisible();
  const url = new URL(popup.url());
  expect(url.origin).toBe(`https://${host}`);
  expect(url.pathname).toBe("/new");
  expect(url.searchParams.get("prompt")).toBe(draft);
  await expect(prompt).toHaveValue(draft);
});
