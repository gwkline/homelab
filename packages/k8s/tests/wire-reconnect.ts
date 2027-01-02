import { makeKubernetesLive } from "../src/live.ts";
import { defaultPolicy } from "../src/reconnect.ts";
import { watchKind } from "../src/watch-kind.ts";
import { confirmed } from "./confirmed.ts";

const wireReconnectPolicy = { ...defaultPolicy, baseMs: 10 };

export const KubernetesWireLive = makeKubernetesLive(wireReconnectPolicy);

// Without the rows listed ahead of the watch, so a test sees the watch's own.
export const watchWireKind: typeof watchKind = (
  client,
  endpoint,
  spec,
  hooks
) => confirmed(watchKind(client, endpoint, spec, hooks, wireReconnectPolicy));
