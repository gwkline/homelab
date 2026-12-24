import { makeKubernetesLive } from "../src/live.ts";
import { defaultPolicy } from "../src/reconnect.ts";
import { watchKind } from "../src/watch-kind.ts";

const wireReconnectPolicy = { ...defaultPolicy, baseMs: 10 };

export const KubernetesWireLive = makeKubernetesLive(wireReconnectPolicy);

export const watchWireKind: typeof watchKind = (
  client,
  endpoint,
  spec,
  hooks
) => watchKind(client, endpoint, spec, hooks, wireReconnectPolicy);
