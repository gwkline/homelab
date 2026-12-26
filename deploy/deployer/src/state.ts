import { DateTime, Effect, Schema } from "effect";

import { command, err } from "./shared.ts";

// An annotation, not a data key: admission only lets the Console write the
// queue while its data holds nothing but `request` and `outcome`.
const annotation = "deployer.homelab/pass";
const configMap = ["-n", "agents"];
const timeout = "--request-timeout=10s";

const State = Schema.Struct({
  checked: Schema.String,
  head: Schema.String,
  remaining: Schema.optionalKey(Schema.Finite),
  reset: Schema.optionalKey(Schema.Finite),
  rollback: Schema.String,
  seen: Schema.String,
  status: Schema.Literals(["done", "pending", "failed"]),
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

export const passState = command("kubectl", [
  ...configMap,
  "get",
  "configmap",
  "deployer-rollback",
  "-o",
  "json",
  timeout,
]).pipe(
  Effect.map(({ exitCode, stdout }) => {
    const queue = exitCode === 0 ? decodeQueue(stdout) : undefined;
    const value = queue?._tag === "Some" ? queue.value : undefined;
    const previous = Schema.decodeUnknownOption(StateJson)(
      value?.metadata.annotations?.[annotation]
    );
    return {
      previous: previous._tag === "Some" ? previous.value : undefined,
      rollback: value?.data?.outcome ?? "",
    };
  })
);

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
    const result = yield* command("kubectl", [
      ...configMap,
      "patch",
      "configmap",
      "deployer-rollback",
      "--type=merge",
      "-p",
      patch,
      timeout,
    ]);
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
// Intervals sit just under a whole minute so a slightly early tick still counts.
const settledSeconds = 590;
const slowSeconds = 170;
const youngHeadSeconds = 600;
const reservedCalls = 30;

export const skipPass = (
  previous: PassState,
  head: string,
  rollback: string,
  now: DateTime.Utc
) => {
  if (head === "" || rollback !== previous.rollback) {
    return false;
  }
  const millis = DateTime.toEpochMillis(now);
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
