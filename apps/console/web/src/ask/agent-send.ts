import { Conversation, SendRequest } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command } from "effect/ui";

import { agentRequest } from "./agent-request.ts";

export class SendToAgent extends Command.Service<SendToAgent>()(
  "ask/SendToAgent",
  {
    args: SendRequest.fields,
    error: Schema.Finite,
    success: Conversation,
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => (input) =>
        agentRequest(client, "/send", Conversation, input).pipe(
          Effect.filterOrFail(
            (reply) =>
              reply.profile === input.profile &&
              (input.sessionId === null || reply.sessionId === input.sessionId),
            () => 503
          )
        )
    )
  );
}
