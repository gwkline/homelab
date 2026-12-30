import { Profiles } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { agentQuerySettings, agentRequest } from "./agent-request.ts";

export class AgentProfiles extends Query.Service<AgentProfiles>()(
  "ask/AgentProfiles",
  {
    ...agentQuerySettings,
    success: Schema.Union([Profiles, Schema.Literal("denied")]),
  }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        agentRequest(client, "/profiles", Profiles).pipe(
          Effect.catchIf(
            (status) => status === 403,
            () => Effect.succeed("denied" as const)
          )
        )
    )
  );
}
