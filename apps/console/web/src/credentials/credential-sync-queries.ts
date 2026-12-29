import { ExternalSecretsRpcs } from "@homelab/api/external-secrets";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import {
  CredentialsClient,
  CredentialsClientLive,
} from "./credential-sync-client.ts";

// Not persisted: a restored reading could claim recovery before the watch does.
export class WatchCredentialSync extends UiRpc.StreamService<WatchCredentialSync>()(
  "credentials/WatchCredentialSync",
  {
    client: CredentialsClient,
    group: ExternalSecretsRpcs,
    idleTimeToLive: "30 seconds",
    tag: "WatchCredentialSync",
  }
) {}

export const CredentialSyncQueries = WatchCredentialSync.layer.pipe(
  Layer.provide(CredentialsClientLive)
);
