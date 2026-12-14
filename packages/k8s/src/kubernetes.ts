import type { LogLine } from "@homelab/domain/logline";
import type { Stream } from "effect";
import { Context } from "effect";

import type {
  KubernetesError,
  NodeEvent,
  PodEvent,
  ResourceEvent,
} from "./errors.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";

// The one Kubernetes boundary Console server uses. A watch is a scoped
// stream: the server opens each one once and shares the fold with every
// client, and closing the scope ends the connection. The hooks let the
// fold observe live/reconnecting/permanent without touching the stream's
// data.
//
// watchKind is the generic surface the registry serves: every resource
// kind — nodes, pods, and each kind a later task adds in one file —
// answers through the same list-once-then-watch story. The typed
// members stay for the two kinds the console folds today.
export class Kubernetes extends Context.Service<
  Kubernetes,
  {
    readonly watchNodes: (
      hooks?: ReconnectHooks | undefined
    ) => Stream.Stream<NodeEvent, KubernetesError>;
    readonly watchPods: (
      hooks?: ReconnectHooks | undefined
    ) => Stream.Stream<PodEvent, KubernetesError>;
    readonly watchKind: <A>(
      spec: KindSpec<A>,
      hooks?: ReconnectHooks | undefined
    ) => Stream.Stream<ResourceEvent<A>, KubernetesError>;
    readonly podLogs?: (
      input: unknown
    ) => Stream.Stream<LogLine, KubernetesError>;
  }
>()("homelab/Kubernetes") {}
