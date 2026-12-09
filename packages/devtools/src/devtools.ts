import type { DevToolState } from "@homelab/domain/devtool";
import { Context } from "effect";
import type { Effect } from "effect";

import type { DevToolsError } from "./errors.ts";

// The tailnet suffix as discovery found it. A name is null until either the
// Ingress reports a hostname or PANEL_TAILNET_NAME supplies one, so the
// console can distinguish "not discovered yet" from a configured suffix.
export interface Tailnet {
  readonly configured: boolean;
  readonly name: string | null;
}

// One pass over the catalogue: the suffix every link was built from, and
// every tool with the verdict it earned. The two travel together so a card
// never re-resolves a link against a suffix that changed underneath it.
export interface DevToolsSnapshot {
  readonly tailnet: Tailnet;
  readonly tools: readonly DevToolState[];
}

// The dev-tools boundary. A snapshot is one evaluation, not a stored value:
// the console asks again on its own cadence, and each answer reads the
// cluster and the probe endpoints afresh.
export class DevTools extends Context.Service<
  DevTools,
  {
    readonly snapshot: Effect.Effect<DevToolsSnapshot, DevToolsError>;
  }
>()("homelab/DevTools") {}
