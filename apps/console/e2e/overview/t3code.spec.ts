import type { Locator, Page } from "playwright/test";
import { expect } from "playwright/test";

import { test } from "../parity/harness.ts";

const addRuntimeIngress = async (page: Page, name: string, host: string) => {
  const runtimeIngress = {
    ingress: {
      backends: [],
      created: "2026-01-01T00:00:00Z",
      hostname: host,
      hosts: [host],
      ingressClass: "tailscale",
      name,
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
};

const expectLaunchToFit = async (link: Locator) => {
  await expect(link).toBeVisible();
  await expect
    .poll(() =>
      link.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const actions = element.parentElement?.getBoundingClientRect();
        return (
          actions !== undefined &&
          bounds.left >= actions.left &&
          bounds.right <= actions.right &&
          element.scrollWidth <= element.clientWidth
        );
      })
    )
    .toBe(true);
};

test("a prompt opens a draft on the selected T3 Code runtime", async ({
  console,
  page,
}) => {
  const host = "t3code-desktop-0.tailtest.example";
  const draft = "Review #5 & report back 🧪\nKeep x+y as written.";
  await addRuntimeIngress(page, "t3code-desktop-0", host);
  const context = page.context();
  await context.route(`https://${host}/new?*`, (route) =>
    route.fulfill({ body: "T3 Code fixture destination" })
  );
  await page.goto(`${console.url}/t3code`);
  await expect(page.getByRole("heading", { name: "Apps" })).toBeVisible();
  await expect(page.getByRole("button", { name: "T3 Code" })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  const tools = page.getByRole("region", { name: "T3 Code" });
  const prompt = page.getByRole("textbox", { name: "New thread prompt" });
  const launch = tools.getByRole("link", {
    name: `Open draft in ${host} (new tab)`,
  });
  await expect(prompt).toBeEditable();
  await expect(launch).toHaveCount(0);
  await prompt.fill(" \n ");
  await expect(launch).toHaveCount(0);
  await prompt.fill("&".repeat(3000));
  await expect(prompt).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText(
    "Shorten the prompt to open a draft link."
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
    tools.getByRole("link", { name: `Open ${host} (new tab)` })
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

test("starts a draft inline and keeps runtime tools available after filtering", async ({
  console,
  page,
}, testInfo) => {
  const host = "t3code-0.tailtest.example";
  const runtime = {
    created: "2026-01-01T00:00:00Z",
    desiredReplicas: 1,
    name: "t3code",
    namespace: "agents",
    readyReplicas: 1,
  };
  await addRuntimeIngress(page, "t3code-0", host);
  await page.routeWebSocket("**/rpc/workloads", (socket) => {
    const upstream = socket.connectToServer();
    upstream.onMessage((frame) =>
      socket.send(
        typeof frame === "string"
          ? frame.replaceAll(
              '"statefulSets":[{',
              `"statefulSets":[${JSON.stringify(runtime)},{`
            )
          : frame
      )
    );
  });
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/workloads`);
  const row = page
    .getByRole("list", { exact: true, name: "Apps" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "T3 Code" }) });
  await expect(
    row.getByRole("link", { name: `Open ${host} (new tab)` })
  ).toHaveAttribute("href", `https://${host}`);
  await expectLaunchToFit(
    row.getByRole("link", { name: `Open ${host} (new tab)` })
  );
  const thread = row.getByRole("button", { name: "New thread" });
  await expect(thread).toHaveAttribute("aria-expanded", "false");
  await thread.click();
  const prompt = row.getByRole("textbox", { name: "New thread prompt" });
  const launch = row.getByRole("link", {
    name: `Open draft in ${host} (new tab)`,
  });
  await expect(launch).toHaveCount(0);
  await prompt.fill("x".repeat(8001));
  await expect(prompt).toHaveAttribute("aria-invalid", "true");
  await expect(launch).toHaveCount(0);
  await prompt.fill("Review #5");
  await expect(launch).toHaveAttribute(
    "href",
    `https://${host}/new?prompt=Review+%235`
  );
  await thread.click();
  await expect(prompt).toBeHidden();
  await thread.click();
  await expect(prompt).toHaveValue("Review #5");
  await expect(launch).toHaveAttribute(
    "href",
    `https://${host}/new?prompt=Review+%235`
  );

  await page
    .getByRole("textbox", { name: "Search workloads" })
    .fill("no such app");
  await expect(
    page.getByText("No matching apps. Try clearing a filter.")
  ).toBeVisible();
  await page.getByRole("button", { name: "T3 Code" }).click();
  const tools = page.getByRole("region", { name: "T3 Code" });
  await expectLaunchToFit(
    tools.getByRole("link", { name: `Open ${host} (new tab)` })
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth === window.innerWidth
      )
    )
    .toBe(true);
  await tools.screenshot({ path: testInfo.outputPath("runtime-card-390.png") });
});
