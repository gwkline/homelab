import { Profiles } from "@homelab/api/hermes-agent";
import { Effect } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { agentQuerySettings, agentRequest } from "./agent-request.ts";

export class AgentProfiles extends Query.Service<AgentProfiles>()(
  "ask/AgentProfiles",
  { ...agentQuerySettings, success: Profiles }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) => () =>
        agentRequest(client, "", Profiles).pipe(
          Effect.catchIf(
            (status) => status === 403,
            () => Effect.succeed([])
          )
        )
    )
  );
}
