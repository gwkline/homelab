import { Option, Schema } from "effect";
import { expect } from "playwright/test";
import type { BrowserContext, Page } from "playwright/test";

import type { ConsoleServer } from "../parity/fixture-types.ts";
import { startConsole, test as base } from "../parity/harness.ts";

const decodeSend = Schema.decodeUnknownOption(
  Schema.Struct({
    profile: Schema.String,
    requestId: Schema.String,
    text: Schema.String,
  })
);
export const sendRequest = (value: unknown) =>
  Option.getOrThrow(decodeSend(value));

export const test = base.extend<{ hermesAgentConsole: ConsoleServer }>({
  hermesAgentConsole: async ({ browserName: _browserName }, use) => {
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
      { hermesAgents: true }
    );
    await use(server);
    await server.close();
  },
});

export const openChat = async (page: Page, url: string, width: number) => {
  await page.setViewportSize({ height: width === 390 ? 844 : 900, width });
  if (width === 390) {
    await page.goto(url);
    await page.getByRole("button", { name: "Show chat" }).click();
  } else {
    await page.goto(`${url}/ask`);
  }
};

export const openSecondChat = async (
  context: BrowserContext,
  url: string,
  width: number
) => {
  const page = await context.newPage();
  await page.setExtraHTTPHeaders({
    "tailscale-user-login": "fixture@example.test",
  });
  await openChat(page, url, width);
  return page;
};

export const selectDefault = async (page: Page) => {
  await page.getByRole("combobox", { name: "Chat with" }).click();
  await page
    .getByRole("option", { exact: true, name: "Hermes · default · Available" })
    .click();
  await expect(
    page.getByText("Hermes fixture · default · Available", { exact: true })
  ).toBeVisible();
};
