import { Conversation, HistoryRequest } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { agentQuerySettings, agentRequest } from "./agent-request.ts";

export class AgentHistory extends Query.Service<AgentHistory>()(
  "ask/AgentHistory",
  {
    ...agentQuerySettings,
    args: { session: Schema.NullOr(HistoryRequest) },
    success: Schema.NullOr(Conversation),
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ session }) =>
          session === null
            ? Effect.succeed(null)
            : agentRequest(client, "/history", Conversation, session).pipe(
                Effect.filterOrFail(
                  (reply) =>
                    reply.profile === session.profile &&
                    reply.sessionId === session.sessionId,
                  () => 503
                ),
                Effect.catchIf(
                  (status) => status === 404,
                  () => Effect.succeed(null)
                )
              )
    )
  );
}
