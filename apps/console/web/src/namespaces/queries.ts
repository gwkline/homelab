import { NamespacesRpcs } from "@homelab/api/namespaces";
import { UiRpc } from "effect/ui";

import { NamespacesClient } from "./namespaces-client.ts";

export class WatchNamespaces extends UiRpc.StreamService<WatchNamespaces>()(
  "namespaces/WatchNamespaces",
  {
    client: NamespacesClient,
    group: NamespacesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchNamespaces",
  }
) {}
