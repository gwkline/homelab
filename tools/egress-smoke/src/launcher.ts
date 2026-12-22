import { fileURLToPath } from "node:url";

import { Process } from "@homelab/process";
import { Clock, Console, Data, Effect, Schema } from "effect";

import { configMap, deadlineSeconds, job, name, namespaces } from "./job.ts";
import type { Namespace } from "./job.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const deadlineGraceSeconds = 15;
const diagnosticLines = 20;
const internalIp =
  '{.items[0].status.addresses[?(@.type=="InternalIP")].address}';
const jobConditions =
  '{range .status.conditions[?(@.status=="True")]}{.type}{" "}{end}';
const waitingReasons =
  "{.items[*].status.containerStatuses[*].state.waiting.reason}";
const startupErrors =
  /ErrImagePull|ImagePullBackOff|CreateContainerConfigError|InvalidImageName/u;
const encodeManifest = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown)
);

class LaunchFailure extends Data.TaggedError("LaunchFailure")<{
  readonly exitCode: number;
  readonly message: string;
}> {}

const kubectl = (
  args: readonly string[],
  options?: { stdin?: string; timeoutMs?: number }
) =>
  Process.use((process) =>
    process.run({ args, command: "kubectl", cwd: repo, ...options })
  );

const print = (write: (text: string) => Effect.Effect<void>, text: string) =>
  text === "" ? Effect.void : write(text.replace(/\n$/u, ""));

const checked = Effect.fnUntraced(function* checked(
  command: ReturnType<typeof kubectl>
) {
  const result = yield* command;
  yield* print(Console.error, result.stderr);
  if (result.exitCode !== 0) {
    return yield* new LaunchFailure({
      exitCode: result.exitCode,
      message: "",
    });
  }
  return result.stdout;
});

const ignoreFailure = (command: ReturnType<typeof kubectl>) =>
  command.pipe(
    Effect.map((result) => result.stdout),
    Effect.orElseSucceed(() => "")
  );

const stateOutput = (command: ReturnType<typeof kubectl>) =>
  command.pipe(
    Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout : "")),
    Effect.orElseSucceed(() => "")
  );

const state = Effect.fnUntraced(function* state(namespace: Namespace) {
  const conditions = (yield* stateOutput(
    kubectl([
      "get",
      "job",
      name,
      "-n",
      namespace,
      "-o",
      `jsonpath=${jobConditions}`,
    ])
  )).split(/\s+/u);
  if (
    conditions.includes("Complete") ||
    conditions.includes("SuccessCriteriaMet")
  ) {
    return "Complete";
  }
  if (conditions.includes("Failed") || conditions.includes("FailureTarget")) {
    return "Failed";
  }
  const waiting = yield* stateOutput(
    kubectl([
      "get",
      "pods",
      "-n",
      namespace,
      "-l",
      `batch.kubernetes.io/job-name=${name}`,
      "-o",
      `jsonpath=${waitingReasons}`,
    ])
  );
  return startupErrors.test(waiting) ? "Failed" : "Running";
});

const waitForJobs = Effect.gen(function* waitForJobs() {
  const start = yield* Clock.currentTimeMillis;
  let pending: readonly Namespace[] = namespaces;
  const failed: Namespace[] = [];
  while (pending.length > 0) {
    const still: Namespace[] = [];
    for (const namespace of pending) {
      const status = yield* state(namespace);
      if (status === "Complete") {
        yield* Console.log(`==> ${namespace}: passed`);
      } else if (status === "Failed") {
        yield* Console.error(`==> ${namespace}: FAILED`);
        failed.push(namespace);
      } else {
        still.push(namespace);
      }
    }
    pending = still;
    if (failed.length > 0 || pending.length === 0) {
      break;
    }
    const now = yield* Clock.currentTimeMillis;
    if (now - start > (deadlineSeconds + deadlineGraceSeconds) * 1000) {
      yield* Console.error(`==> timed out waiting for: ${pending.join(" ")}`);
      return pending;
    }
    yield* Effect.sleep("2 seconds");
  }
  return failed;
});

const cleanup = Effect.gen(function* cleanup() {
  for (const namespace of namespaces) {
    yield* kubectl([
      "delete",
      "configmap",
      name,
      "-n",
      namespace,
      "--ignore-not-found",
    ]).pipe(Effect.ignore);
  }
});

const runSmoke = Effect.fnUntraced(function* runSmoke(
  env: Readonly<Record<string, string | undefined>>,
  probe: string
) {
  const lanTarget =
    env.EGRESS_SMOKE_LAN_TARGET ||
    (yield* checked(
      kubectl(["get", "nodes", "-o", `jsonpath=${internalIp}`])
    )).replace(/\n+$/u, "");
  const lanPort = env.EGRESS_SMOKE_LAN_PORT || "6443";
  if (lanTarget === "") {
    return yield* new LaunchFailure({
      exitCode: 1,
      message: "FAIL: no node InternalIP; set EGRESS_SMOKE_LAN_TARGET",
    });
  }

  yield* Effect.addFinalizer(() => cleanup);
  for (const namespace of namespaces) {
    yield* checked(
      kubectl(
        [
          "delete",
          "job",
          name,
          "-n",
          namespace,
          "--ignore-not-found",
          "--cascade=foreground",
          "--wait=true",
        ],
        { timeoutMs: deadlineSeconds * 1000 }
      )
    );
    yield* checked(
      kubectl(
        ["apply", "--server-side", `--field-manager=${name}`, "-f", "-"],
        {
          stdin: yield* encodeManifest(configMap(namespace, probe)),
        }
      )
    );
    yield* checked(
      kubectl(["apply", "-f", "-"], {
        stdin: yield* encodeManifest(job(namespace, lanTarget, lanPort)),
      })
    );
    yield* Console.log(
      `==> started job/${name} in ${namespace} (LAN probe ${lanTarget}:${lanPort})`
    );
  }

  const failed = yield* waitForJobs;
  for (const namespace of namespaces) {
    yield* Console.log(`----- ${namespace} -----`);
    yield* print(
      Console.log,
      yield* ignoreFailure(
        kubectl(["logs", `job/${name}`, "-n", namespace, "--tail=-1"])
      )
    );
  }
  for (const namespace of failed) {
    const result = yield* kubectl([
      "describe",
      "job",
      name,
      "-n",
      namespace,
    ]).pipe(Effect.option);
    if (result._tag === "Some") {
      yield* print(Console.error, result.value.stderr);
      const lines = result.value.stdout.replace(/\n$/u, "").split("\n");
      yield* print(Console.error, lines.slice(-diagnosticLines).join("\n"));
    }
  }
  if (failed.length > 0) {
    return 1;
  }
  yield* Console.log(`PASS: egress policy holds in: ${namespaces.join(" ")}`);
  return 0;
});

export const launchSmoke = (
  env: Readonly<Record<string, string | undefined>>,
  probe: string
) =>
  runSmoke(env, probe).pipe(
    Effect.scoped,
    Effect.matchEffect({
      onFailure: (error) =>
        print(Console.error, error.message).pipe(
          Effect.as(error._tag === "LaunchFailure" ? error.exitCode : 1)
        ),
      onSuccess: Effect.succeed,
    })
  );
