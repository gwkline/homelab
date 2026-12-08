import { Context } from "effect";
import type { Stream } from "effect";

import type { KubernetesError, NodeEvent, PodEvent } from "./errors.ts";

// The one Kubernetes boundary the panel server uses. A watch is a scoped
// stream: the server opens each one once and shares the fold with every
// client, and closing the scope ends the connection.
export class Kubernetes extends Context.Service<
  Kubernetes,
  {
    readonly watchNodes: Stream.Stream<NodeEvent, KubernetesError>;
    readonly watchPods: Stream.Stream<PodEvent, KubernetesError>;
  }
>()("homelab/Kubernetes") {}
