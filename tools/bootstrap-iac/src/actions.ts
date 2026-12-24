import type * as Kubernetes from "@alchemy.run/kubernetes";
import { hardenLive } from "@homelab/image-policy/src/harden.ts";
import { expectSuccess, Process } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import * as Alchemy from "alchemy";
import { Effect, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { repoRoot } from "./objects.ts";

class BootstrapError extends Schema.TaggedError<
  BootstrapError,
  { readonly brand: unique symbol }
>()("BootstrapError", { message: Schema.String }) {}

export const kubeconfigOf = Effect.fnUntraced(function* kubeconfigOf({
  auth,
}: Kubernetes.Connection) {
  if (auth.kind === "kubeconfig" && auth.path !== undefined) {
    return auth.path;
  }
  return yield* new BootstrapError({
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

// Each of these overrides what --kubeconfig selects, which would send helm to a
// different cluster or identity than the kubectl steps.
const HELM_CONNECTION_ENV = [
  "HELM_KUBEAPISERVER",
  "HELM_KUBEASGROUPS",
  "HELM_KUBEASUSER",
  "HELM_KUBECAFILE",
  "HELM_KUBECONTEXT",
  "HELM_KUBEINSECURE_SKIP_TLS_VERIFY",
  "HELM_KUBETLS_SERVER_NAME",
  "HELM_KUBETOKEN",
];

export const helmCommand = (args: readonly string[]) =>
  ChildProcess.make("helm", args, {
    cwd: repoRoot,
    env: Object.fromEntries(
      HELM_CONNECTION_ENV.map((name) => [name, undefined])
    ),
    extendEnv: true,
    stderr: "inherit",
    stdout: "inherit",
  });

interface HelmUpgradeInput {
  readonly connection: Kubernetes.Connection;
  readonly chart: string;
  readonly namespace: string;
  readonly repo: string;
  readonly valuesFile: string;
  readonly version: string;
  // Anything that should re-run the action when it changes.
  readonly revision: unknown;
}

// For a chart whose live objects a controller also writes: a forced server-side
// apply would take those fields from it (deploy/image-policy/README.md).
export const HelmUpgrade = Alchemy.Action(
  "Homelab.HelmUpgrade",
  ({
    chart,
    connection,
    namespace,
    repo,
    valuesFile,
    version,
  }: HelmUpgradeInput) =>
    Effect.gen(function* helmUpgrade() {
      const kubeconfig = yield* kubeconfigOf(connection);
      const spawner = yield* ChildProcessSpawner;
      const helmVersion = yield* spawner.string(
        ChildProcess.make("helm", ["version", "--short"])
      );
      const exitCode = yield* spawner.exitCode(
        helmCommand([
          "--kubeconfig",
          kubeconfig,
          "upgrade",
          "--install",
          chart,
          chart,
          "--repo",
          repo,
          "--version",
          version,
          "--namespace",
          namespace,
          "--create-namespace",
          "--values",
          valuesFile,
          ...(helmVersion.startsWith("v4.") ? ["--server-side=false"] : []),
        ])
      );
      if (exitCode !== 0) {
        return yield* new BootstrapError({
          message: `helm upgrade ${chart} exited with code ${exitCode}`,
        });
      }
      return { ready: true };
    })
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
