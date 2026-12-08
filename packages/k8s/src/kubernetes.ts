import type { Stream } from "effect";
import { Context } from "effect";

import type { KubernetesError, NodeEvent, PodEvent } from "./errors.ts";
import type { ReconnectHooks } from "./reconnect.ts";

// The one Kubernetes boundary the panel server uses. A watch is a scoped
// stream: the server opens each one once and shares the fold with every
// client, and closing the scope ends the connection. The hooks let the
// fold observe live/reconnecting/permanent without touching the stream's
// data.
export class Kubernetes extends Context.Service<
  Kubernetes,
  {
    readonly watchNodes: (
      hooks?: ReconnectHooks | undefined
    ) => Stream.Stream<NodeEvent, KubernetesError>;
    readonly watchPods: (
      hooks?: ReconnectHooks | undefined
    ) => Stream.Stream<PodEvent, KubernetesError>;
  }
>()("homelab/Kubernetes") {}
