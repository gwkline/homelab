import type * as Kubernetes from "@alchemy.run/kubernetes";
import { hardenLive } from "@homelab/image-policy/src/harden.ts";
import { expectSuccess, Process } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import * as Alchemy from "alchemy";
import { Effect, Schema } from "effect";

class UnsupportedConnection extends Schema.TaggedError<
  UnsupportedConnection,
  { readonly brand: unique symbol }
>()("UnsupportedConnection", { message: Schema.String }) {}

export const kubeconfigOf = Effect.fnUntraced(function* kubeconfigOf({
  auth,
}: Kubernetes.Connection) {
  if (auth.kind === "kubeconfig" && auth.path !== undefined) {
    return auth.path;
  }
  return yield* new UnsupportedConnection({
    message: "The bootstrap stack needs a kubeconfig file connection",
  });
});

interface KubectlInput {
  readonly connection: Kubernetes.Connection;
  readonly commands: readonly (readonly string[])[];
  // Anything that should re-run the action when it changes.
  readonly revision: unknown;
}

// Alchemy returns as soon as the API server accepts an object; the runbook's
// readiness gates have to be explicit nodes in the graph.
export const Kubectl = Alchemy.Action(
  "Homelab.Kubectl",
  ({ connection, commands }: KubectlInput) =>
    Effect.gen(function* runKubectl() {
      const kubeconfig = yield* kubeconfigOf(connection);
      const process = yield* Process;
      for (const args of commands) {
        yield* process
          .run({
            args: ["--kubeconfig", kubeconfig, ...args],
            command: "kubectl",
            timeoutMs: 330_000,
          })
          .pipe(Effect.flatMap(expectSuccess));
      }
      return { ready: true };
    }).pipe(Effect.provide(ProcessLive))
);

// The same live patch the runbook runs after helm (deploy/image-policy).
export const HardenImagePolicy = Alchemy.Action(
  "Homelab.HardenImagePolicy",
  ({
    connection,
  }: {
    readonly connection: Kubernetes.Connection;
    readonly revision: unknown;
  }) =>
    kubeconfigOf(connection).pipe(
      Effect.flatMap((kubeconfig) => hardenLive({ kubeconfig })),
      Effect.map((message) => ({ message })),
      Effect.provide(ProcessLive)
    )
);
