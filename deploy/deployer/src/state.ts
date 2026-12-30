import { resolveDeployerKubeconfig } from "@homelab/apps-iac/deployer";
import { DateTime, Effect, Schema } from "effect";

import { hermesHoldAnnotation } from "./hermes-hold.ts";
import { command, err, fail } from "./shared.ts";
import { openWindow, readWorkQueue, windowAnnotation } from "./work-gate.ts";

// An annotation, not a data key: admission only lets the Console write the
// queue while its data holds nothing but `request` and `outcome`.
const annotation = "deployer.homelab/pass";
const configMap = ["-n", "agents"];
const timeout = "--request-timeout=10s";

const State = Schema.Struct({
  checked: Schema.String,
  head: Schema.String,
  hermesHold: Schema.optionalKey(Schema.String),
  legacyHermes: Schema.optionalKey(Schema.Literal("held")),
  remaining: Schema.optionalKey(Schema.Finite),
  reset: Schema.optionalKey(Schema.Finite),
  rollback: Schema.String,
  seen: Schema.String,
  status: Schema.Literals(["done", "pending", "failed"]),
  window: Schema.optionalKey(Schema.String),
  workT3code: Schema.optionalKey(
    Schema.Literals(["deferred", "reconciled", "healthy"])
  ),
});
export type PassState = {
  -readonly [Key in keyof typeof State.Type]: (typeof State.Type)[Key];
};

const StateJson = Schema.fromJsonString(State);
const encodeState = Schema.encodeEffect(StateJson);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const decodeQueue = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      metadata: Schema.Struct({
        annotations: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String)
        ),
      }),
    })
  )
);

export const remoteHead = command("git", [
  "ls-remote",
  "https://github.com/gwkline/homelab.git",
  "refs/heads/main",
]).pipe(
  Effect.map(({ exitCode, stdout }) =>
    exitCode === 0 ? (stdout.split("\t")[0] ?? "") : ""
  )
);

// kubectl does not infer in-cluster credentials for this bookkeeping call.
// Keep the generated config outside /tmp/deployer, which a full pass removes.
export const stateKubeOptions = (
  env: NodeJS.ProcessEnv,
  resolve: typeof resolveDeployerKubeconfig = resolveDeployerKubeconfig
) => {
  if (
    env.KUBECONFIG ||
    !env.KUBERNETES_SERVICE_HOST ||
    !env.KUBERNETES_SERVICE_PORT
  ) {
    return Effect.succeed({});
  }
  return resolve("/tmp").pipe(
    Effect.map((config) => ({ env: { KUBECONFIG: config } })),
    Effect.orElseSucceed(() => ({}))
  );
};

export const passState = Effect.gen(function* readPassState() {
  const options = yield* stateKubeOptions(process.env);
  const { exitCode, stderr, stdout } = yield* readWorkQueue(options);
  const queue = exitCode === 0 ? decodeQueue(stdout) : undefined;
  const missing =
    exitCode !== 0 &&
    stderr.trim() ===
      'Error from server (NotFound): configmaps "deployer-rollback" not found';
  if (queue?._tag !== "Some" && !missing) {
    return yield* fail("cannot read deployer controls; applying nothing");
  }
  const value = queue?._tag === "Some" ? queue.value : undefined;
  const previous = Schema.decodeUnknownOption(StateJson)(
    value?.metadata.annotations?.[annotation]
  );
  return {
    hermesHold: value?.metadata.annotations?.[hermesHoldAnnotation],
    previous: previous._tag === "Some" ? previous.value : undefined,
    rollback: value?.data?.outcome ?? "",
    window: value?.metadata.annotations?.[windowAnnotation],
  };
});

// Losing the record only costs an extra full pass, so a failed write is logged
// and the sync carries on.
export const writePassState = Effect.fnUntraced(
  function* writePassState(state: PassState) {
    const patch = yield* encodeJson({
      metadata: {
        annotations: {
          [annotation]: yield* encodeState(state),
        },
      },
    });
    const options = yield* stateKubeOptions(process.env);
    const result = yield* command(
      "kubectl",
      [
        ...configMap,
        "patch",
        "configmap",
        "deployer-rollback",
        "--type=merge",
        "-p",
        patch,
        timeout,
      ],
      options
    );
    if (result.exitCode !== 0) {
      yield* err("cannot record this pass; the next one will run in full\n");
    }
  },
  Effect.catchCause(() =>
    err("cannot record this pass; the next one will run in full\n")
  )
);

// GitHub allows this address 60 anonymous calls an hour and a full pass makes
// two, so an unchanged HEAD is rechecked only as often as it can matter.
// Intervals sit just under a whole number of one-minute ticks.
const settledSeconds = 590;
const slowSeconds = 170;
const youngHeadSeconds = 600;
const reservedCalls = 30;

export const skipPass = (
  previous: PassState,
  head: string,
  rollback: string,
  now: DateTime.Utc,
  window?: string,
  hermesHold?: string
) => {
  if (
    head === "" ||
    rollback !== previous.rollback ||
    window !== previous.window ||
    hermesHold !== previous.hermesHold
  ) {
    return false;
  }
  const millis = DateTime.toEpochMillis(now);
  if (
    openWindow(window, millis) &&
    !openWindow(window, Date.parse(previous.checked))
  ) {
    return false;
  }
  const since = (time: string) => (millis - Date.parse(time)) / 1000;
  const low =
    (previous.remaining ?? Number.POSITIVE_INFINITY) <= reservedCalls &&
    millis / 1000 < (previous.reset ?? 0);
  let interval = low ? slowSeconds : 0;
  if (head === previous.head) {
    if (previous.status === "done") {
      interval = settledSeconds;
    } else if (since(previous.seen) >= youngHeadSeconds) {
      interval = slowSeconds;
    }
  }
  return since(previous.checked) < interval;
};
