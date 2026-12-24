// Builds a disposable Kind cluster from the stack and proves the operators are
// serving. It then deploys again the way a person would, by kubeconfig and with
// no state for the objects already there, and deletes the cluster.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(nodePath.join(tmpdir(), "bootstrap-iac-"));
const cluster = process.env["BOOTSTRAP_LOCAL_CLUSTER"] || "bootstrap-iac";
const kubeconfig = nodePath.join(scratch, "kubeconfig");
const env = {
  ...process.env,
  ALCHEMY_TELEMETRY_DISABLED: "1",
  BOOTSTRAP_LOCAL_CLUSTER: cluster,
  KUBECONFIG: kubeconfig,
};

interface RunOptions {
  readonly input?: string;
  readonly environment?: NodeJS.ProcessEnv;
}

const run = (
  command: string,
  args: string[],
  { input, environment = env }: RunOptions = {}
) => {
  const result = spawnSync(command, args, {
    cwd: workspace,
    encoding: "utf-8",
    env: environment,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  });
  process.stdout.write(result.stdout ?? "");
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
  return result.stdout;
};

const alchemy = (
  stage: string,
  environment: NodeJS.ProcessEnv,
  ...args: string[]
) =>
  run(
    "npm",
    [
      "exec",
      "--",
      "alchemy",
      ...args,
      "--config",
      "alchemy.run.ts",
      "--stage",
      `${stage}-${process.pid}`,
      "--yes",
      "--no-input",
    ],
    { environment }
  );

const byKubeconfig = { ...env, BOOTSTRAP_LOCAL_CLUSTER: undefined };

const expect = (args: string[], wanted: string) => {
  const actual = run("kubectl", args);
  if (!actual.includes(wanted)) {
    throw new Error(`kubectl ${args.join(" ")} lacks ${wanted}`);
  }
};

// A forced server-side apply would take the namespace selector from the webhook
// controller, which owns it.
const refuteForcedWebhooks = () => {
  for (const kind of ["mutating", "validating"]) {
    const managers = run("kubectl", [
      "get",
      `${kind}webhookconfiguration`,
      "policy.sigstore.dev",
      "-o",
      "jsonpath={.metadata.managedFields[*].manager}",
    ]);
    if (managers.includes("alchemy")) {
      throw new Error(`alchemy manages fields of the ${kind} image webhook`);
    }
  }
};

const check = () => {
  run("kubectl", ["get", "priorityclass", "homelab-platform", "homelab-batch"]);
  for (const [namespace, name] of [
    ["external-secrets", "external-secrets"],
    ["external-secrets", "external-secrets-webhook"],
    ["cosign-system", "policy-controller-webhook"],
    ["cnpg-system", "cnpg-controller-manager"],
  ] as const) {
    run("kubectl", [
      "-n",
      namespace,
      "rollout",
      "status",
      `deploy/${name}`,
      "--timeout=180s",
    ]);
  }
  expect(
    [
      "get",
      "mutatingwebhookconfiguration",
      "policy.sigstore.dev",
      "-o",
      "jsonpath={.webhooks[*].matchConditions[*].name}",
    ],
    "exclude-status"
  );
  refuteForcedWebhooks();
  run("kubectl", ["-n", "tailscale", "get", "deploy/operator"]);
  run("kubectl", ["get", "proxyclass", "homelab", "homelab-console"]);
  for (const namespace of [
    "external-secrets",
    "cnpg-system",
    "cosign-system",
  ]) {
    run("kubectl", ["-n", namespace, "get", "networkpolicy/allow-webhook"]);
  }
  // Round-trips the ESO admission webhook through the default-deny policies.
  run("kubectl", ["create", "--dry-run=server", "-f", "-"], {
    input: JSON.stringify({
      apiVersion: "external-secrets.io/v1",
      kind: "SecretStore",
      metadata: { name: "probe", namespace: "default" },
      spec: { provider: { fake: { data: [] } } },
    }),
  });
};

let failed = true;
let adopted = false;
try {
  alchemy("verify", env, "deploy");
  check();
  adopted = true;
  alchemy("adopt", byKubeconfig, "deploy", "--force");
  check();
  failed = false;
} finally {
  if (failed) {
    spawnSync("kubectl", ["get", "pods", "-A"], { env, stdio: "inherit" });
  }
  try {
    if (process.env["BOOTSTRAP_KEEP"] !== "1") {
      if (adopted) {
        alchemy("adopt", byKubeconfig, "destroy");
      }
      alchemy("verify", env, "destroy");
      rmSync(scratch, { force: true, recursive: true });
    }
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(`cleanup failed: ${String(error)}\n`);
    spawnSync("kind", ["delete", "cluster", "--name", cluster], {
      env,
      stdio: "inherit",
    });
  }
}
