// Entrypoint for hermes pods: auth git, sync repos, start hermes.
//
// Default mode is the messaging gateway (Telegram/Discord/etc.) so the agent
// is reachable without a shell. For interactive TUI use:
//   kubectl exec -it hermes-0 -n agents -- hermes
// Override with HERMES_COMMAND (e.g. "hermes gateway start").
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { boot } from "./boot.ts";
import type { Handover } from "./boot.ts";

// Node ignores SIGPIPE and SIGXFSZ, and execve keeps ignored signals, so env
// restores them. It also reports a missing command as 127, where execve of a
// missing path would abort Node.
const handOver = ({ args, command, environment }: Handover) =>
  Effect.sync(() => {
    process.execve?.(
      "/usr/bin/env",
      ["env", "--default-signal=PIPE,XFSZ", "--", command, ...args],
      environment
    );
  });

boot({
  environment: process.env,
  homelabCheckout: "/data/home/homelab",
  sidecarSource: "/opt/hermes/plugins/platforms/photon/sidecar",
}).pipe(
  Effect.flatMap(handOver),
  Effect.provide(Layer.provideMerge(ProcessLive, NodeServices.layer)),
  NodeRuntime.runMain
);
