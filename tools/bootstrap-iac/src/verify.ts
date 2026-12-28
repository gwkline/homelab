// Builds a disposable Kind cluster from the stack and proves the operators are
// serving. It then deploys again the way a person would, by kubeconfig and with
// no state for the objects already there, and deletes the cluster.
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";

import { runCommand, withKind } from "./kind.ts";
import type { KindCluster } from "./kind.ts";

const workspace = fileURLToPath(new URL("../", import.meta.url));
const secretStoreProbe = JSON.stringify({
  apiVersion: "external-secrets.io/v1",
  kind: "SecretStore",
  metadata: { name: "probe", namespace: "default" },
  spec: { provider: { fake: { data: [] } } },
});

class VerifyError extends Schema.TaggedError<
  VerifyError,
  { readonly brand: unique symbol }
>()("VerifyError", { message: Schema.String }) {}

const alchemy = (
  env: NodeJS.ProcessEnv,
  pid: number,
  stage: string,
  ...args: string[]
) =>
  runCommand(
    "npm",
    [
      "exec",
      "--",
      "alchemy",
      ...args,
      "--config",
      "alchemy.run.ts",
      "--stage",
      `${stage}-${pid}`,
      "--yes",
      "--no-input",
    ],
    { cwd: workspace, env }
  );

const byKubeconfig = (env: NodeJS.ProcessEnv) => ({
  ...env,
  BOOTSTRAP_LOCAL_CLUSTER: undefined,
});

// A forced server-side apply would take the namespace selector from the webhook
// controller, which owns it.
const refuteForcedWebhooks = Effect.fnUntraced(function* refuteForcedWebhooks(
  cluster: KindCluster
) {
  for (const webhook of ["mutating", "validating"]) {
    const managers = yield* runCommand(
      "kubectl",
      [
        "get",
        `${webhook}webhookconfiguration`,
        "policy.sigstore.dev",
        "-o",
        "jsonpath={.metadata.managedFields[*].manager}",
      ],
      { ...cluster, stdout: "capture" }
    );
    if (managers.includes("alchemy")) {
      return yield* new VerifyError({
        message: `alchemy manages fields of the ${webhook} image webhook`,
      });
    }
  }
});

const check = Effect.fnUntraced(function* check(cluster: KindCluster) {
  const kubectl = (args: readonly string[]) =>
    runCommand("kubectl", args, cluster);
  yield* kubectl(["get", "priorityclass", "homelab-platform", "homelab-batch"]);
  for (const [namespace, name] of [
    ["external-secrets", "external-secrets"],
    ["external-secrets", "external-secrets-webhook"],
    ["external-secrets", "external-secrets-cert-controller"],
    ["cosign-system", "policy-controller-webhook"],
    ["cnpg-system", "cnpg-controller-manager"],
    ["cert-manager", "cert-manager-webhook"],
    ["cnpg-system", "barman-cloud"],
  ] as const) {
    yield* kubectl([
      "-n",
      namespace,
      "rollout",
      "status",
      `deploy/${name}`,
      "--timeout=180s",
    ]);
  }
  const matchConditionArgs = [
    "get",
    "mutatingwebhookconfiguration",
    "policy.sigstore.dev",
    "-o",
    "jsonpath={.webhooks[*].matchConditions[*].name}",
  ];
  const conditions = yield* runCommand("kubectl", matchConditionArgs, {
    ...cluster,
    stdout: "capture",
  });
  if (!conditions.includes("exclude-status")) {
    return yield* new VerifyError({
      message: `kubectl ${matchConditionArgs.join(" ")} lacks exclude-status`,
    });
  }
  yield* refuteForcedWebhooks(cluster);
  yield* kubectl(["-n", "tailscale", "get", "deploy/operator"]);
  yield* kubectl([
    "explain",
    "proxyclass.spec.statefulSet.pod.nodeSelector",
    "--api-version=tailscale.com/v1alpha1",
  ]);
  yield* kubectl([
    "get",
    "proxyclass",
    "homelab",
    "homelab-core-standalone",
    "homelab-ingress",
  ]);
  for (const namespace of [
    "external-secrets",
    "cnpg-system",
    "cert-manager",
    "cosign-system",
  ]) {
    yield* kubectl(["-n", namespace, "get", "networkpolicy/allow-webhook"]);
  }
  yield* kubectl([
    "-n",
    "cnpg-system",
    "get",
    "networkpolicy/allow-barman-cloud",
  ]);
  // Round-trips the ESO admission webhook through the default-deny policies.
  yield* runCommand("kubectl", ["create", "--dry-run=server", "-f", "-"], {
    ...cluster,
    input: secretStoreProbe,
  });
});

export const verify = Effect.fnUntraced(function* verify(
  env: NodeJS.ProcessEnv,
  pid: number
) {
  const cluster = env["BOOTSTRAP_LOCAL_CLUSTER"] || "bootstrap-iac";
  let adopted = false;
  yield* withKind(
    {
      acquire: (kind) => alchemy(kind.env, pid, "verify", "deploy"),
      cluster,
      cwd: workspace,
      env: {
        ...env,
        ALCHEMY_TELEMETRY_DISABLED: "1",
        BOOTSTRAP_LOCAL_CLUSTER: cluster,
      },
      keep: env["BOOTSTRAP_KEEP"] === "1",
      release: (kind) =>
        Effect.gen(function* () {
          if (adopted) {
            yield* alchemy(byKubeconfig(kind.env), pid, "adopt", "destroy");
          }
          yield* alchemy(kind.env, pid, "verify", "destroy");
        }),
      scratchPrefix: "bootstrap-iac-",
    },
    (kind) =>
      Effect.gen(function* () {
        yield* check(kind);
        adopted = true;
        yield* alchemy(
          byKubeconfig(kind.env),
          pid,
          "adopt",
          "deploy",
          "--force"
        );
        yield* check(kind);
      })
  );
});

const [, entry] = process.argv;
if (
  entry !== undefined &&
  pathToFileURL(realpathSync(entry)).href === import.meta.url
) {
  NodeRuntime.runMain(
    verify(process.env, process.pid).pipe(Effect.provide(NodeServices.layer))
  );
}
