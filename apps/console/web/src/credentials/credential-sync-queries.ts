import { CredentialSync } from "@homelab/api/external-secrets";
import { Effect, Layer, Schedule, Stream } from "effect";
import { Query } from "effect/ui";

import {
  CredentialsClient,
  CredentialsClientLive,
} from "./credential-sync-client.ts";
import { expireStale } from "./credential-sync.ts";

const backoff = Schedule.min([
  Schedule.exponential(500, 1.5),
  Schedule.spaced(5000),
]);

// Not persisted: a restored reading could claim recovery before the watch does.
export class WatchCredentialSync extends Query.StreamService<WatchCredentialSync>()(
  "credentials/WatchCredentialSync",
  { args: {}, idleTimeToLive: "30 seconds", success: CredentialSync }
) {}

// UiRpc reconnects only a watch that has already answered, which would leave
// one dropped before its first answer unavailable until a reload. A frame the
// schema rejects dies rather than fails, and would take the page down with it.
export const CredentialSyncQueries = WatchCredentialSync.toLayer(
  Effect.map(
    CredentialsClient,
    (client) => () =>
      client.WatchCredentialSync().pipe(
        Stream.catchDefect((defect) => Stream.fail(defect)),
        Stream.tapError(() => Query.reconnecting),
        Stream.retry(backoff),
        Stream.orDie,
        expireStale
      )
  )
).pipe(Layer.provide(CredentialsClientLive));
