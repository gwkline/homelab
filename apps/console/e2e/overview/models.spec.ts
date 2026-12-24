import { AxeBuilder } from "@axe-core/playwright";
import { expect } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test } from "../parity/harness.ts";

const offlineTest = test.extend<{ modelsOfflineConsole: ConsoleServer }>({
  modelsOfflineConsole: async ({ browserName: _browserName }, use) => {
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
      true
    );
    await use(server);
    await server.close();
  },
});

test("the sidebar Chat link selects Chat even when already at /ask", async ({
  console,
  page,
}) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto(`${console.url}/ask`);
  const views = page.getByRole("group", { name: "Chat views" });
  await views.getByRole("button", { name: "Models" }).click();
  const skip = page.getByRole("link", { name: "Skip to chat" });
  await skip.focus();
  await skip.press("Enter");
  await expect(views.getByRole("button", { name: "Models" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { exact: true, name: "Chat" }).click();
  await expect(page).toHaveURL(`${console.url}/ask`);
  await expect(views.getByRole("button", { name: "Chat" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await views.getByRole("button", { name: "Models" }).click();
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { exact: true, name: "Chat" }).click();
  await expect(views.getByRole("button", { name: "Chat" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});

test("the palette Chat command selects Chat without leaving /ask", async ({
  console,
  page,
}) => {
  await page.goto(`${console.url}/ask`);
  const views = page.getByRole("group", { name: "Chat views" });
  await views.getByRole("button", { name: "Models" }).click();
  await page.getByRole("button", { name: /Search/u }).click();
  await page.getByRole("combobox", { name: "Search commands" }).fill("Chat");
  await page.getByRole("option", { exact: true, name: "Chat" }).click();
  await expect(page).toHaveURL(`${console.url}/ask`);
  await expect(
    page.getByRole("dialog", { name: "Command palette" })
  ).toBeHidden();
  await expect(views.getByRole("button", { name: "Chat" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
});

test("lists models and saves email only when an operator flags a corrected prediction", async ({
  console,
  page,
}, testInfo) => {
  const rpcMethods: string[] = [];
  await page.routeWebSocket("**/rpc/models", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      for (const tag of ["ClassifyEmail", "SaveEmailFeedback"]) {
        if (typeof frame === "string" && frame.includes(tag)) {
          rpcMethods.push(tag);
        }
      }
      server.send(frame);
    });
  });
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(console.url);
  await page.getByRole("button", { exact: true, name: "Models" }).click();
  await expect(page).toHaveURL(console.url);
  const cards = page.getByRole("list", { name: "Model registry" });
  await expect(cards.getByText("Ready", { exact: true })).toHaveCount(2);
  await expect(cards.getByText("v3 keeper / v5 archive")).toBeVisible();
  await expect(cards.getByText("Apple GPU")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("models-registry.png") });
  await cards.getByRole("link", { name: "Try Email classifier" }).click();
  const email = page.getByRole("region", {
    name: "Email classifier playground",
  });
  await email
    .getByRole("textbox", { name: "From" })
    .fill("Sam <sam@example.test>");
  await email
    .getByRole("textbox", { name: "Subject" })
    .fill("Re: Lunch Thursday");
  await email
    .getByRole("textbox", { name: "Snippet" })
    .fill("Would noon work for you?");
  await email.getByRole("button", { name: "Classify email" }).click();
  await expect(
    email.getByRole("heading", { name: "Prediction: Respond" })
  ).toBeVisible();
  await expect(
    email.getByRole("meter", { name: "Respond probability" })
  ).toHaveAttribute("aria-valuetext", "87%");
  await expect(email.getByRole("meter")).toHaveCount(3);
  await expect(email.getByText(/24\.2 ms/u)).toBeVisible();
  expect(rpcMethods).toEqual(["ClassifyEmail"]);
  const flag = email.getByRole("button", { name: "Flag misclassification" });
  await expect(flag).toBeDisabled();
  await email
    .getByRole("combobox", { name: "Correct label" })
    .selectOption("archive");
  await email.screenshot({ path: testInfo.outputPath("email-playground.png") });
  await flag.click();
  await expect(email.getByRole("status")).toContainText(
    "Example saved for the next training run."
  );
  expect(rpcMethods).toEqual(["ClassifyEmail", "SaveEmailFeedback"]);
  await page.reload();
  await page.getByRole("button", { exact: true, name: "Models" }).click();
  await expect(email.getByRole("textbox", { name: "Snippet" })).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "Would noon work"
  );
});

test("viewers can classify but cannot flag, even with operator headers in the RPC frame", async ({
  console,
  page,
}) => {
  await page.setExtraHTTPHeaders({
    "tailscale-user-login": "viewer@example.test",
  });
  await page.goto(`${console.url}/models`);
  const email = page.getByRole("region", {
    name: "Email classifier playground",
  });
  await email.getByRole("textbox", { name: "Subject" }).fill("Fixture subject");
  await email.getByRole("button", { name: "Classify email" }).click();
  await expect(
    email.getByText("Only Console operators can flag misclassifications.")
  ).toBeVisible();
  await expect(
    email.getByRole("button", { name: "Flag misclassification" })
  ).toHaveCount(0);
  const response = await page.evaluate(() => {
    const socket = new WebSocket(`ws://${location.host}/rpc/models`);
    const { promise, reject, resolve } = Promise.withResolvers<string>();
    socket.addEventListener("error", reject, { once: true });
    socket.addEventListener(
      "message",
      ({ data }) => {
        socket.close();
        resolve(String(data));
      },
      { once: true }
    );
    socket.addEventListener(
      "open",
      () =>
        socket.send(
          `${JSON.stringify({
            _tag: "Request",
            headers: [["tailscale-user-login", "fixture@example.test"]],
            id: "1",
            payload: {
              correctLabel: "archive",
              email: { from: "", snippet: "", subject: "Fixture subject" },
              predictedLabel: "respond",
            },
            tag: "SaveEmailFeedback",
          })}\n`
        ),
      { once: true }
    );
    return promise;
  });
  expect(response).toContain('"value":"forbidden"');
});

test("generates one voice or compares with a chosen classic year; prompt and drafts stay ephemeral", async ({
  console,
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto(`${console.url}/models`);
  const voice = page.getByRole("region", { name: "Gavin Voice playground" });
  const prompt = voice.getByRole("textbox", { name: "Writing prompt" });
  const year = voice.getByRole("combobox", { name: "Classic year" });
  await expect(year).toHaveCount(0);
  await prompt.fill("Reply to Sam about lunch Thursday.");
  await voice.getByRole("button", { name: "Generate draft" }).click();
  await expect(
    voice.getByText("Sounds great, I’ll see you there!")
  ).toBeVisible();
  await voice
    .getByRole("combobox", { exact: true, name: "Voice" })
    .selectOption("compare");
  await year.selectOption("2016");
  await voice.getByRole("button", { name: "Compare voices" }).click();
  await expect(
    voice.getByRole("heading", { name: "Classic · 2016" })
  ).toBeVisible();
  await expect(
    voice.getByText("I think I can make it. See you then!")
  ).toBeVisible();
  await expect(
    voice.getByText("Sounds great, I’ll see you there!")
  ).toBeVisible();
  await voice.screenshot({ path: testInfo.outputPath("voice-playground.png") });
  await page.setViewportSize({ height: 900, width: 390 });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
  await expect(page).toHaveURL(/\/models$/u);
  await page.reload();
  await expect(prompt).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "lunch Thursday"
  );
});

offlineTest(
  "the writing playground distinguishes unreachable from unconfigured registers",
  async ({ modelsOfflineConsole, page }) => {
    await page.goto(`${modelsOfflineConsole.url}/models`);
    const voice = page.getByRole("region", { name: "Gavin Voice playground" });
    await voice
      .getByRole("combobox", { exact: true, name: "Voice" })
      .selectOption("compare");
    await voice
      .getByRole("textbox", { name: "Writing prompt" })
      .fill("Synthetic example.");
    await voice.getByRole("button", { name: "Compare voices" }).click();
    await expect(
      voice.getByText("This endpoint is unreachable. Try again later.")
    ).toBeVisible();
    await expect(
      voice.getByText("This endpoint is not configured.")
    ).toBeVisible();
  }
);
