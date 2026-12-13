import { Context } from "effect";
import type { Effect } from "effect";

import type { DnsOutcome, HttpsOutcome, TcpOutcome } from "./outcome.ts";

// The three ways a check reaches a destination. They are one service so a
// test can answer them from a script and the live layer is the only code
// that touches the network.
export interface ProbeShape {
  readonly dns: (host: string) => Effect.Effect<DnsOutcome>;
  readonly https: (
    url: string,
    timeoutMs: number
  ) => Effect.Effect<HttpsOutcome>;
  readonly tcp: (
    host: string,
    port: number,
    timeoutMs: number
  ) => Effect.Effect<TcpOutcome>;
}

export class Probe extends Context.Service<Probe, ProbeShape>()(
  "homelab/EgressSmoke/Probe"
) {}
