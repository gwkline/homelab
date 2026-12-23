import { expectSuccess, Process } from "@homelab/process";
import { Console, Effect } from "effect";
import { FileSystem } from "effect/FileSystem";

import {
  crashyPods,
  isBackOff,
  observeCrashy,
  readSnapshot,
} from "./crashy.ts";
import { KindTools, root } from "./kind-tools.ts";
import { ScenarioError } from "./scenario-error.ts";

const seed = "packages/fixtures/kind/seed";
const nodeReady = 'jsonpath={.status.conditions[?(@.type=="Ready")].status}';

const pass = (message: string) => Console.log(`  ok: ${message}`);

const waitFor = Effect.fnUntraced(function* (
  description: string,
  seconds: number,
  read: Effect.Effect<string>,
  matches: (value: string) => boolean
) {
  let last = "";
  return yield* Effect.gen(function* () {
    last = yield* read;
    while (!matches(last)) {
      yield* Effect.sleep("5 seconds");
      last = yield* read;
    }
    return last;
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${seconds} seconds`,
      orElse: () =>
        Effect.fail(
          new ScenarioError({
            message: `timed out waiting for ${description} (last: ${last || "none"})`,
          })
        ),
    })
  );
});

interface ScenarioOptions {
  readonly cluster: string;
  readonly keep: boolean;
  readonly seconds: number;
}

const openCluster = Effect.fnUntraced(function* (cluster: string) {
  const fs = yield* FileSystem;
  const { run } = yield* Process;
  const tools = yield* KindTools;
  const directory = yield* fs.makeTempDirectoryScoped({
    prefix: "console-e2e-kube.",
  });
  const env = { KUBECONFIG: `${directory}/config` };
  const kubeconfig = yield* tools
    .run("kind", ["get", "kubeconfig", "--name", cluster])
    .pipe(
      Effect.mapError(
        () =>
          new ScenarioError({
            message: `no kind cluster named ${cluster} — create one first`,
          })
      )
    );
  yield* fs.writeFileString(env.KUBECONFIG, kubeconfig, { mode: 0o600 });
  const kubectl = (args: readonly string[]) =>
    Effect.suspend(() => run({ args, command: "kubectl", cwd: root, env }));
  const context = `kind-${cluster}`;
  const current = yield* kubectl(["config", "current-context"]).pipe(
    Effect.flatMap(expectSuccess),
    Effect.map((result) => result.stdout.trim()),
    Effect.orElseSucceed(() => "")
  );
  if (current !== context) {
    return yield* new ScenarioError({
      message: `the exported kubeconfig does not point at ${context}`,
    });
  }
  return { env, kubectl };
});

type Kubectl = Effect.Success<ReturnType<typeof openCluster>>["kubectl"];

const readField = (kubectl: Kubectl, args: readonly string[]) =>
  kubectl(args).pipe(
    Effect.flatMap(expectSuccess),
    Effect.map((result) => result.stdout.trim()),
    Effect.orElseSucceed(() => "")
  );

const nodeDown = Effect.fnUntraced(function* (
  kubectl: Kubectl,
  seconds: number
) {
  const tools = yield* KindTools;
  yield* Console.log("==> node-down: one worker stops answering");
  const nodes = yield* kubectl([
    "get",
    "nodes",
    "-l",
    "!node-role.kubernetes.io/control-plane",
    "--no-headers",
    "-o",
    "custom-columns=NAME:.metadata.name",
  ]).pipe(Effect.flatMap(expectSuccess));
  const node = nodes.stdout
    .split("\n")
    .map((line) => line.trim())
    .find((name) => name.includes("worker"));
  if (node === undefined) {
    return yield* new ScenarioError({
      message: "no worker node found to stop",
    });
  }
  yield* Effect.acquireUseRelease(
    tools.run("docker", ["stop", node]),
    () =>
      waitFor(
        `${node} NotReady`,
        seconds,
        readField(kubectl, ["get", "node", node, "-o", nodeReady]),
        // A stopped kubelet becomes Unknown; kubectl renders it as NotReady.
        (ready) => ready !== "" && ready !== "True"
      ).pipe(
        Effect.tap((ready) => pass(`${node} is NotReady (${ready})`)),
        Effect.tapError(() =>
          kubectl(["get", "node", node, "-o", "wide"]).pipe(
            Effect.flatMap((result) =>
              Console.error(
                "  node state at failure:",
                result.stdout,
                result.stderr
              )
            ),
            Effect.ignore
          )
        )
      ),
    () => tools.run("docker", ["start", node]).pipe(Effect.asVoid)
  );
});

const healthyPods = [
  ["console is Running", "agents", "console", "Running"],
  [
    "knowledge-retrieval is Running",
    "agents",
    "knowledge-retrieval",
    "Running",
  ],
  ["worker-x is Running", "sandbox", "worker-x", "Running"],
  ["done-job has Succeeded", "sandbox", "done-job", "Succeeded"],
  ["builder pods are Running", "sandbox", "builder-7", "Running"],
] as const;

export const runScenarios = Effect.fnUntraced(function* ({
  cluster,
  keep,
  seconds,
}: ScenarioOptions) {
  const { run } = yield* Process;
  const tools = yield* KindTools;
  const { env, kubectl } = yield* openCluster(cluster);

  yield* Console.log(
    "==> regenerate the seed from the catalog (the drift guard)"
  );
  yield* tools.run("node", [
    "--experimental-strip-types",
    "packages/fixtures/kind/gen-seed.mjs",
  ]);
  const diff = yield* run({
    args: ["diff", "--quiet", "--", `${seed}/`],
    command: "git",
    cwd: root,
  });
  if (diff.exitCode === 1) {
    return yield* new ScenarioError({
      message:
        "the committed seed does not match the catalog — regenerate and commit it",
    });
  }
  yield* expectSuccess(diff);

  const apply = (file: string) =>
    kubectl(["apply", "-f", `${seed}/${file}.yaml`]).pipe(
      Effect.flatMap(expectSuccess)
    );
  yield* Console.log("==> seed the catalog");
  yield* apply("namespaces");
  // Replay from before seeding to catch waiting states that end before the watch connects.
  const raw = yield* kubectl(["get", "--raw", crashyPods]).pipe(
    Effect.flatMap(expectSuccess),
    Effect.mapError(
      () =>
        new ScenarioError({ message: "could not list crashy before seeding" })
    )
  );
  const snapshot = yield* readSnapshot(raw.stdout).pipe(
    Effect.mapError(
      () =>
        new ScenarioError({
          message:
            "could not read the pre-seed snapshot and resourceVersion for crashy",
        })
    )
  );
  yield* apply("pods");
  yield* apply("rbac-denied");

  yield* Console.log("==> crashloop: the API server reports it, not a label");
  if (!snapshot.items.some(isBackOff)) {
    yield* observeCrashy(
      tools,
      seconds,
      env,
      snapshot.metadata.resourceVersion
    );
  }
  yield* pass("crashy waits in CrashLoopBackOff");

  yield* Console.log("==> healthy: the catalog's pods reach their states");
  for (const [description, namespace, pod, phase] of healthyPods) {
    yield* waitFor(
      description,
      seconds,
      readField(kubectl, [
        "get",
        "pod",
        pod,
        "-n",
        namespace,
        "-o",
        "jsonpath={.status.phase}",
      ]),
      (value) => value === phase
    );
    yield* pass(description);
  }

  yield* Console.log("==> api-denied: the console-denied identity is refused");
  const authorization = yield* kubectl([
    "auth",
    "can-i",
    "list",
    "pods",
    "-n",
    "sandbox",
    "--as=system:serviceaccount:sandbox:console-denied",
  ]);
  const denied = `${authorization.stdout}${authorization.stderr}`.trim();
  yield* Console.log(
    `  can-i list pods as console-denied -> ${denied} (expect no)`
  );
  if (denied !== "no") {
    return yield* new ScenarioError({
      message: "console-denied can list pods (expected refusal)",
    });
  }

  yield* keep
    ? Console.log("==> node-down skipped (CONSOLE_E2E_KEEP=1)")
    : nodeDown(kubectl, seconds);
  yield* Console.log(
    "PASS: every seeded scenario is observable in the cluster"
  );
}, Effect.scoped);
