import { Schema } from "effect";

import type { AppConfig } from "./config.ts";
import { fetchJson, probe } from "./http-client.ts";

const Completion = Schema.Struct({
  choices: Schema.NonEmptyArray(
    Schema.Struct({
      message: Schema.Struct({ content: Schema.NonEmptyString }),
    })
  ),
});

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export const createChatClient = (
  config: Pick<AppConfig, "chatBaseUrl" | "timeoutMs"> & {
    model: string | undefined;
  }
) => ({
  // @effect-diagnostics-next-line asyncFunction:off -- native fetch boundary
  complete: async (messages: ChatMessage[]) => {
    const { choices } = await fetchJson(
      `${config.chatBaseUrl}/v1/chat/completions`,
      {
        body: JSON.stringify({ messages, model: config.model }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
      config.timeoutMs,
      Completion
    );
    return choices[0].message.content.trim();
  },
  ready: () => probe(`${config.chatBaseUrl}/v1/models`, config.timeoutMs),
});
