import { Option, Schema } from "effect";
import { expect } from "playwright/test";

import {
  openChat,
  selectDefault,
  sendRequest,
  test,
} from "./hermes-agent-chat-fixture.ts";

const agentOption = "Hermes · default · Available";
const agentPath = "/api/hermes-agents";
const agentStatus = "Hermes fixture · default · Available";
const slow = {
  answer: "Synthetic default reply 1.",
  question: "Synthetic slow question",
};
const retry = {
  answer: "Synthetic default reply 2.",
  question: "Synthetic retry question",
};
const turns = [slow, retry];
const decodeSession = Schema.decodeUnknownOption(
  Schema.Struct({ sessionId: Schema.String.check(Schema.isUUID()) })
);

for (const width of [390, 1440]) {
  test(`Hermes shows turns appended from a second tab after sending at ${width}px`, async ({
    context,
    hermesAgentConsole: { url },
    page,
  }) => {
    await openChat(page, url, width);
    await selectDefault(page);
    await page
      .getByRole("textbox", { name: "Your question" })
      .fill(slow.question);
    await page.getByRole("button", { name: "Send message" }).click();
    const log = page.getByRole("log", { name: "Agent conversation" });
    await expect(log.getByText(slow.answer, { exact: true })).toBeVisible();
    const second = await context.newPage();
    await second.setExtraHTTPHeaders({
      "tailscale-user-login": "fixture@example.test",
    });
    await openChat(second, url, width);
    const secondLog = second.getByRole("log", { name: "Agent conversation" });
    await expect(
      secondLog.getByText(slow.answer, { exact: true })
    ).toBeVisible();
    await second
      .getByRole("textbox", { name: "Your question" })
      .fill(retry.question);
    await second.getByRole("button", { name: "Send message" }).click();
    await expect(
      secondLog.getByText(retry.answer, { exact: true })
    ).toBeVisible();
    await expect(log.getByText(retry.answer, { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(log.getByText(slow.question, { exact: true })).toHaveCount(1);
    await expect(log.getByText(retry.question, { exact: true })).toHaveCount(1);
    await page.getByRole("combobox", { name: "Chat with" }).click();
    await page
      .getByRole("option", { name: "Hermes · homelab · Available" })
      .click();
    await expect(log.getByText(slow.answer, { exact: true })).toHaveCount(0);
    await expect(log.getByText(retry.answer, { exact: true })).toHaveCount(0);
  });

  test(`Hermes restores a rejected draft for correction or discard at ${width}px`, async ({
    hermesAgentConsole: { url },
    page,
  }, info) => {
    const requests: ReturnType<typeof sendRequest>[] = [];
    await page.route(`${url}${agentPath}/send`, async (route) => {
      const request = sendRequest(route.request().postDataJSON());
      if (requests.push(request) === 2) {
        await route.continue();
      } else {
        await route.fulfill({ status: 400 });
      }
    });
    await openChat(page, url, width);
    await selectDefault(page);
    const input = page.getByRole("textbox", { name: "Your question" });
    const send = page.getByRole("button", { name: "Send message" });
    const error = page.getByText(
      "This message was rejected. Edit or clear your draft."
    );
    await input.fill("Synthetic rejected question");
    await send.click();
    await expect(error).toBeVisible();
    await expect(input).toHaveValue("Synthetic rejected question");
    await expect(send).toBeDisabled();
    await input.press("Enter");
    await expect(
      page.getByRole("button", { name: "Retry message" })
    ).toHaveCount(0);
    expect(requests).toHaveLength(1);
    const screenshot = info.outputPath("hermes-rejected-draft.png");
    await page.screenshot({ path: screenshot });
    await input.fill(slow.question);
    await expect(send).toBeEnabled();
    await input.press("Enter");
    await input.press("Enter");
    const log = page.getByRole("log", { name: "Agent conversation" });
    await expect(log.getByText(slow.answer, { exact: true })).toBeVisible();
    await expect(log.getByText(slow.question, { exact: true })).toHaveCount(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
      profile: "default",
      text: slow.question,
    });
    expect(requests[1]?.requestId).not.toBe(requests[0]?.requestId);
    await input.fill("Synthetic discarded question");
    await send.click();
    await expect(error).toBeVisible();
    await expect(input).toHaveValue("Synthetic discarded question");
    await input.clear();
    await expect(error).toHaveCount(0);
    await expect(send).toBeDisabled();
    expect(requests).toHaveLength(3);
  });

  test(`Hermes keeps a removed profile selected until explicitly switched at ${width}px`, async ({
    hermesAgentConsole,
    page,
  }, info) => {
    let removeProfile = false;
    const profilesPath = `${hermesAgentConsole.url}${agentPath}/profiles`;
    await page.route(profilesPath, async (route) => {
      if (!removeProfile) {
        await route.continue();
        return;
      }
      await route.fulfill({
        json: [{ available: true, backend: "fixture", profile: "homelab" }],
      });
    });
    const listing = page.waitForResponse(profilesPath);
    await openChat(page, hermesAgentConsole.url, width);
    const response = await listing;
    expect(response.status()).toBe(200);
    const picker = page.getByRole("combobox", { name: "Chat with" });
    await picker.click();
    await page.getByRole("option", { exact: true, name: agentOption }).click();
    await expect(page.getByText(agentStatus, { exact: true })).toBeVisible();
    const input = page.getByRole("textbox", { name: "Your question" });
    await input.fill("Synthetic unsent question");
    const send = page.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled();
    removeProfile = true;
    await page.waitForResponse(profilesPath);
    await expect(picker).toContainText("Hermes · default · Unavailable");
    await expect(
      page.getByText("Hermes fixture · default · Unavailable", { exact: true })
    ).toBeVisible();
    await expect(input).toHaveValue("Synthetic unsent question");
    await expect(send).toBeDisabled();
    await input.press("Enter");
    await expect(input).toHaveValue("Synthetic unsent question");
    await expect(send).toBeDisabled();
    await page.screenshot({ path: info.outputPath("hermes-unavailable.png") });
    await picker.click();
    await page
      .getByRole("option", { name: "Local chat · Qwen 3 8B · Homelab" })
      .click();
    await expect(picker).toContainText("Local chat · Qwen 3 8B · Homelab");
    await expect(input).toHaveValue("");
  });

  test(`Hermes agent waits, reports a lost reply, and retries exactly once at ${width}px`, async ({
    hermesAgentConsole,
    page,
  }, info) => {
    const release = Promise.withResolvers<boolean>();
    const requests: unknown[] = [];
    const accepted: unknown[] = [];
    const endpoint = `${hermesAgentConsole.url}${agentPath}`;
    await page.route(`${endpoint}/send`, async (route) => {
      const attempt = requests.push(route.request().postDataJSON());
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      accepted.push(await response.json());
      if (attempt === 1) {
        await release.promise;
      }
      await route.fulfill(attempt === 2 ? { status: 500 } : { response });
    });

    await openChat(page, hermesAgentConsole.url, width);
    const picker = page.getByRole("combobox", { name: "Chat with" });
    await picker.click();
    await page.getByRole("option", { exact: true, name: agentOption }).click();
    await expect(page.getByText(agentStatus, { exact: true })).toBeVisible();
    const input = page.getByRole("textbox", { name: "Your question" });
    const send = page.getByRole("button", { name: "Send message" });
    const log = page.getByRole("log", { name: "Agent conversation" });
    await input.fill(slow.question);
    await send.click();
    // slop: release the intercepted browser response even when an assertion fails.
    try {
      await expect(page.getByText("Sending…", { exact: true })).toBeVisible();
      await expect.poll(() => accepted.length).toBe(1);
      await expect(log.getByText(slow.answer, { exact: true })).toHaveCount(0);
      await input.fill("Synthetic duplicate attempt");
      await expect(send).toBeDisabled();
      await input.press("Enter");
      await expect(input).toHaveValue("Synthetic duplicate attempt");
      expect(requests).toHaveLength(1);
    } finally {
      release.resolve(true);
    }
    await expect(log.getByText(slow.answer, { exact: true })).toBeVisible();
    await input.fill(retry.question);
    await send.click();
    await expect(
      page.getByText(
        "Couldn’t confirm the message. Retry when this profile is available.",
        { exact: true }
      )
    ).toBeVisible();
    await expect(picker).toContainText(agentOption);
    await expect(log.getByText(retry.question, { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("hermes-retry.png") });
    await page.getByRole("button", { name: "Retry message" }).click();
    await expect(log.getByText(retry.answer, { exact: true })).toBeVisible();
    expect(requests).toHaveLength(3);
    const { sessionId } = Option.getOrThrow(decodeSession(accepted[0]));
    expect(requests[1]).toEqual({
      profile: "default",
      requestId: expect.any(String),
      sessionId,
      text: retry.question,
    });
    expect(requests[2]).toEqual(requests[1]);
    expect(accepted[2]).toEqual(accepted[1]);
    const history = await page.request.post(`${endpoint}/history`, {
      data: { profile: "default", sessionId },
      headers: {
        origin: hermesAgentConsole.url,
        "tailscale-user-login": "fixture@example.test",
      },
    });
    expect(history.status()).toBe(200);
    expect(await history.json()).toEqual({
      profile: "default",
      sessionId,
      turns,
    });
    await Promise.all(
      turns.flatMap(({ answer, question }) => [
        expect(log.getByText(question, { exact: true })).toHaveCount(1),
        expect(log.getByText(answer, { exact: true })).toHaveCount(1),
      ])
    );
  });

  test(`Hermes agent denies the viewer and stays out of their picker at ${width}px`, async ({
    hermesAgentConsole,
    page,
  }) => {
    const headers = { "tailscale-user-login": "viewer@example.test" };
    await page.setExtraHTTPHeaders(headers);
    const endpoint = `${hermesAgentConsole.url}${agentPath}`;
    const listing = page.waitForResponse(`${endpoint}/profiles`);
    await openChat(page, hermesAgentConsole.url, width);
    const profiles = await listing;
    expect(profiles.status()).toBe(403);
    const sessionId = "10000000-0000-4000-8000-000000000001";
    const history = { profile: "default", sessionId };
    const operations = [
      ["history", history],
      [
        "send",
        { ...history, requestId: sessionId, text: "Synthetic denied question" },
      ],
    ] as const;
    await Promise.all(
      operations.map(async ([operation, data]) => {
        const response = await page.request.post(`${endpoint}/${operation}`, {
          data,
          headers: { ...headers, origin: hermesAgentConsole.url },
        });
        expect(response.status()).toBe(403);
      })
    );
    const picker = page.getByRole("combobox", { name: "Chat model" });
    await picker.click();
    await expect(
      page.getByRole("option", { name: "Qwen 3 8B · Homelab" })
    ).toBeVisible();
    await expect(page.getByRole("option", { name: /^Hermes ·/u })).toHaveCount(
      0
    );
    await expect(page.getByRole("combobox", { name: "Chat with" })).toHaveCount(
      0
    );
  });
}
