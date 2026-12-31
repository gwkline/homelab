import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Process } from "@homelab/process";
import type { Command, CommandSpec } from "@homelab/process/command";
import { ProcessLive } from "@homelab/process/live";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import type { FileSystem } from "effect/FileSystem";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

interface Result {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

type Options = Pick<CommandSpec, "cwd" | "env" | "stdin">;

export class ExitCode {
  readonly code: number;

  constructor(code: number) {
    this.code = code;
  }
}

export const DeployerOutput = Context.Reference<{
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}>("homelab/deployer/Output", {
  defaultValue: () => ({
    stderr: (text) => process.stderr.write(text),
    stdout: (text) => process.stdout.write(text),
  }),
});

export const out = (text: string) =>
  DeployerOutput.pipe(
    Effect.flatMap(({ stdout }) => Effect.sync(() => stdout(text)))
  );
export const err = (text: string) =>
  DeployerOutput.pipe(
    Effect.flatMap(({ stderr }) => Effect.sync(() => stderr(text)))
  );
export const stripNewlines = (text: string) => text.replace(/\n+$/u, "");

export const fail = Effect.fnUntraced(function* fail(message: string) {
  yield* err(`${message}\n`);
  return yield* Effect.fail(new ExitCode(1));
});

export const command = Effect.fnUntraced(function* command(
  name: Command,
  args: readonly string[],
  options: Options = {}
) {
  const runner = yield* Process;
  return yield* runner.run({
    args,
    command: name,
    maxOutputBytes: 64 * 1024 * 1024,
    timeoutMs: 210_000,
    ...options,
  });
});

const capture = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.runFold(
    Stream.decodeText(stream),
    () => "",
    (all, chunk) => all + chunk
  );

export const spawn = Effect.fnUntraced(function* spawn(
  name: "jq" | "kubectl",
  args: readonly string[],
  options: Options = {},
  mode?: "combined" | "stderr"
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* captureProcess() {
      const child = yield* spawner.spawn(
        ChildProcess.make(name, args, {
          ...options,
          extendEnv: true,
          stdin:
            options.stdin === undefined
              ? "ignore"
              : Stream.encodeText(Stream.make(options.stdin)),
          stdout: mode === "stderr" ? "ignore" : "pipe",
        })
      );
      return yield* Effect.all(
        {
          exitCode: child.exitCode,
          stderr:
            mode === "combined" ? Effect.succeed("") : capture(child.stderr),
          stdout:
            mode === "stderr"
              ? Effect.succeed("")
              : capture(mode === "combined" ? child.all : child.stdout),
        },
        { concurrency: "unbounded" }
      );
    })
  );
});

export const report = Effect.fnUntraced(function* report(
  result: Result,
  print = false
) {
  if (result.stderr) {
    yield* err(result.stderr);
  }
  if (print && result.stdout) {
    yield* out(result.stdout);
  }
  return result;
});

export const check = Effect.fnUntraced(function* check(
  result: Result,
  print = false
) {
  yield* report(result, print);
  if (result.exitCode !== 0) {
    return yield* Effect.fail(new ExitCode(result.exitCode));
  }
  return result.stdout;
});

export const jq = (args: readonly string[], stdin?: string) =>
  spawn("jq", args, stdin === undefined ? {} : { stdin });

const template = `def template:
  .spec.template | del(.metadata.annotations["kubectl.kubernetes.io/restartedAt"]) |
  if .metadata.annotations == {} then del(.metadata.annotations) else . end;`;

const RevisionAnnotation = "deployer.homelab/revision";
const HistoryAnnotation = "deployer.homelab/history";
const IntentAnnotation = "deployer.homelab/intent";
const HashAnnotation = "deployer.homelab/hash";
const SyncedRevisionAnnotation = "deployer.homelab/synced-revision";
const SyncedHashAnnotation = "deployer.homelab/synced-hash";
const decodeObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject)
);
const decodeJsonObject = Schema.decodeUnknownEffect(Schema.JsonObject);
const decodeOptionalObject = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.JsonObject)
);
const encodeObject = Schema.encodeEffect(
  Schema.fromJsonString(Schema.JsonObject)
);
const annotations = (metadata: Schema.JsonObject) =>
  decodeOptionalObject(metadata.annotations ?? null);

const decorateWorkload = Effect.fnUntraced(function* decorateWorkload(
  revision: string,
  object: KubeObject
) {
  if (object.kind !== "Deployment" && object.kind !== "StatefulSet") {
    return object;
  }
  const { metadata } = object;
  const jsonMetadata = yield* decodeJsonObject(metadata);
  const spec = yield* decodeJsonObject(object["spec"]);
  const existing = yield* annotations(jsonMetadata);
  const { creationTimestamp: _creationTimestamp, ...intentMetadata } =
    jsonMetadata;
  const { template: _template, ...intentSpec } = spec;
  const { status: _status, ...rest } = yield* decodeJsonObject(object);
  const intent = yield* encodeObject({
    ...rest,
    metadata: intentMetadata,
    spec: intentSpec,
  });
  // A rollback applies the stored intent, which carries no hash, so the next
  // sync sees a mismatch and stamps its own revision again.
  const hash = createHash("sha256")
    .update(yield* encodeObject(yield* decodeJsonObject(object)))
    .digest("hex");
  return {
    ...object,
    metadata: {
      ...metadata,
      annotations: {
        ...existing,
        [RevisionAnnotation]: revision,
        [IntentAnnotation]: intent,
        [HashAnnotation]: hash,
      },
    },
  };
});

const identityFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      apiVersion: Schema.optionalKey(Schema.Unknown),
      kind: Schema.optionalKey(Schema.Unknown),
      metadata: Schema.optionalKey(Schema.Unknown),
    })
  )
);
const identityNames = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.optionalKey(Schema.Unknown),
    namespace: Schema.optionalKey(Schema.Unknown),
  })
);

/**
 * How a kubectl response relates to the object that was asked for. A field
 * that is present and differs makes the answer another object whichever other
 * fields are missing, so a partial answer cannot hide a mismatch.
 */
const requestedIdentity = (
  input: string,
  apiVersion: string,
  kind: string,
  namespace: string,
  name: string
) => {
  const returned = identityFields(input);
  if (returned._tag === "None") {
    return "unreadable";
  }
  const names = identityNames(returned.value.metadata);
  const metadata = names._tag === "Some" ? names.value : {};
  const returnedKind = returned.value.kind;
  const fields = [
    [returned.value.apiVersion, returned.value.apiVersion === apiVersion],
    [
      returnedKind,
      typeof returnedKind === "string" &&
        returnedKind !== "" &&
        returnedKind.toLowerCase() === kind.toLowerCase(),
    ],
    [metadata.namespace, metadata.namespace === namespace],
    [metadata.name, metadata.name === name],
  ] as const;
  if (
    fields.some(
      ([value, same]) => !same && value !== undefined && value !== null
    )
  ) {
    return "another";
  }
  return fields.every(([, same]) => same) ? "requested" : "unreadable";
};

/**
 * True when a kubectl response is the object that was asked for. A response
 * for another object must not steer a later change to the requested one.
 */
export const isRequestedObject = (
  input: string,
  apiVersion: string,
  kind: string,
  namespace: string,
  name: string
) =>
  requestedIdentity(input, apiVersion, kind, namespace, name) === "requested";

/** True when any identity field a response carries is not the one asked for. */
export const isAnotherObject = (
  input: string,
  apiVersion: string,
  kind: string,
  namespace: string,
  name: string
) => requestedIdentity(input, apiVersion, kind, namespace, name) === "another";

const liveWorkload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({
        annotations: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String)
        ),
        generation: Schema.optionalKey(Schema.Int),
      }),
      spec: Schema.optionalKey(
        Schema.Struct({ replicas: Schema.optionalKey(Schema.Int) })
      ),
      status: Schema.optionalKey(
        Schema.Struct({
          availableReplicas: Schema.optionalKey(Schema.Int),
          currentRevision: Schema.optionalKey(Schema.String),
          observedGeneration: Schema.optionalKey(Schema.Int),
          readyReplicas: Schema.optionalKey(Schema.Int),
          replicas: Schema.optionalKey(Schema.Int),
          updateRevision: Schema.optionalKey(Schema.String),
          updatedReplicas: Schema.optionalKey(Schema.Int),
        })
      ),
    })
  )
);

const stringAnnotations = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.String)
);
const annotationsOf = (object: KubeObject) => {
  const decoded = stringAnnotations(object.metadata.annotations);
  return decoded._tag === "Some" ? decoded.value : undefined;
};

export const revisionOf = (object: KubeObject) =>
  annotationsOf(object)?.[RevisionAnnotation] ?? "";

/** Keeps the live revision on a workload whose desired manifest is unchanged. */
export const keepRevision = (object: KubeObject, live: string): KubeObject => {
  const current = liveWorkload(live);
  const desired = annotationsOf(object);
  if (current._tag === "None" || !desired) {
    return object;
  }
  const annotationsNow = current.value.metadata.annotations;
  const revision = annotationsNow?.[RevisionAnnotation];
  return revision && annotationsNow[HashAnnotation] === desired[HashAnnotation]
    ? {
        ...object,
        metadata: {
          ...object.metadata,
          annotations: { ...desired, [RevisionAnnotation]: revision },
        },
      }
    : object;
};

/**
 * True when this revision and manifest were already confirmed and every replica
 * still runs. A rebuilt image changes the manifest without a new revision.
 */
export const settled = (revision: string, live: string) => {
  const current = liveWorkload(live);
  if (current._tag === "None") {
    return false;
  }
  const { metadata, spec, status } = current.value;
  const replicas = spec?.replicas ?? 1;
  return (
    metadata.annotations?.[SyncedRevisionAnnotation] === revision &&
    metadata.annotations[SyncedHashAnnotation] ===
      metadata.annotations[HashAnnotation] &&
    status?.observedGeneration === metadata.generation &&
    (status?.replicas ?? 0) === replicas &&
    (status?.updatedReplicas ?? 0) === replicas &&
    (status?.readyReplicas ?? 0) === replicas &&
    status?.currentRevision === status?.updateRevision
  );
};

export const deployerObjects = Effect.fnUntraced(function* deployerObjects(
  revision: string,
  objects: readonly KubeObject[]
) {
  const manifests: KubeObject[] = [];
  for (const object of objects) {
    manifests.push(yield* decorateWorkload(revision, object));
  }
  return manifests;
});

export const rolloutTemplate = Effect.fnUntraced(function* rolloutTemplate(
  spec: Schema.JsonObject
) {
  const pod = yield* decodeOptionalObject(spec.template ?? null);
  const metadata = yield* decodeOptionalObject(pod?.metadata ?? null);
  const existing = metadata && (yield* annotations(metadata));
  if (!existing) {
    return pod;
  }
  const { "kubectl.kubernetes.io/restartedAt": _restart, ...remaining } =
    existing;
  if (Object.keys(remaining).length > 0) {
    return { ...pod, metadata: { ...metadata, annotations: remaining } };
  }
  const { annotations: _annotations, ...rest } = metadata ?? {};
  return { ...pod, metadata: rest };
});

export const goodRolloutPatch = Effect.fnUntraced(
  function* goodRolloutPatch(revision: string, at: string, input: string) {
    const workload = yield* decodeObject(input);
    const metadata = yield* decodeJsonObject(workload.metadata);
    const existing = yield* annotations(metadata);
    if (existing?.[RevisionAnnotation] !== revision) {
      return { exitCode: 4, stderr: "", stdout: "" };
    }
    const history = yield* decodeObject(existing[HistoryAnnotation] ?? "{}");
    const good = yield* decodeOptionalObject(history.good ?? null);
    const pod = yield* rolloutTemplate(yield* decodeJsonObject(workload.spec));
    const unchanged = isDeepStrictEqual(good?.template ?? null, pod);
    const hash = existing[HashAnnotation];
    if (
      unchanged &&
      existing[SyncedRevisionAnnotation] === revision &&
      existing[SyncedHashAnnotation] === hash
    ) {
      return { exitCode: 0, stderr: "", stdout: "" };
    }
    const next = unchanged
      ? history
      : {
          // oxlint-disable-next-line sort-keys -- Keep the stored history annotation's serialization stable.
          good: { revision, at, template: pod },
          previous: good,
        };
    const encodedHistory = yield* encodeObject(next);
    const stdout = yield* encodeObject({
      // oxlint-disable-next-line sort-keys -- Keep the rollout patch's serialization stable.
      metadata: {
        resourceVersion: metadata.resourceVersion ?? null,
        annotations: {
          [HistoryAnnotation]: encodedHistory,
          "deployer.homelab/synced-at": at,
          [SyncedRevisionAnnotation]: revision,
          ...(hash ? { [SyncedHashAnnotation]: hash } : {}),
        },
      },
    });
    return { exitCode: 0, stderr: "", stdout };
  },
  Effect.orElseSucceed(() => ({
    exitCode: 5,
    stderr: "cannot read rollout history from kubectl\n",
    stdout: "",
  }))
);

export const rollbackManifest = (request: string, input: string) =>
  jq(
    [
      "-ec",
      "--argjson",
      "request",
      request,
      `
    ${template}
    def keep_live($desired):
      if type == "object" and ($desired | type) == "object" then
        with_entries(select(.key as $key | $desired | has($key)) |
          .key as $key | .value |= keep_live($desired[$key]))
      else . end;
    .metadata as $meta |
    select($meta.uid == $request.app.uid and $meta.annotations["deployer.homelab/revision"] != null and
      .spec.paused != true and .spec.updateStrategy.type != "OnDelete") |
    ($meta.annotations["deployer.homelab/history"] | fromjson) as $history |
    (if template == $history.good.template then $history.previous else $history.good end) as $prior |
    select($prior.revision == $request.previous.revision and $prior.at == $request.previous.at and
      ($prior.template.spec | type) == "object") |
    $meta.annotations["deployer.homelab/intent"] as $intent |
    ($intent | fromjson) as $desired |
    select($desired.apiVersion == .apiVersion and $desired.kind == .kind and
      $desired.metadata.name == $meta.name and ($desired.metadata.namespace // "default") == $meta.namespace) |
    keep_live($desired) |
    .spec.template = $prior.template |
    .metadata += {uid: $meta.uid, resourceVersion: $meta.resourceVersion} |
    .metadata.annotations += {"deployer.homelab/revision": $prior.revision,
      "deployer.homelab/rollback-id": $request.id, "deployer.homelab/intent": $intent}
  `,
    ],
    input
  );

export const confirmedRollbackPatch = (
  request: string,
  generation: string,
  input: string
) =>
  jq(
    [
      "-ec",
      "--argjson",
      "request",
      request,
      "--argjson",
      "generation",
      generation,
      `
    ${template}
    .metadata as $meta |
    select($meta.uid == $request.app.uid and $meta.generation == $generation and
      $meta.annotations["deployer.homelab/rollback-id"] == $request.id and
      $meta.annotations["deployer.homelab/revision"] == $request.previous.revision) |
    ($meta.annotations["deployer.homelab/history"] | fromjson) as $history |
    template as $template |
    (if $history.good.template == $template then $history
     elif $history.previous.template == $template then {good: $history.previous, previous: $history.good}
     else empty end) as $next |
    select($next.good.revision == $request.previous.revision and $next.good.at == $request.previous.at) |
    {metadata: {resourceVersion: $meta.resourceVersion, annotations: {
      "deployer.homelab/history": ($next | tojson)
    }}}
  `,
    ],
    input
  );

export const statefulRollbackPods = (
  uid: string,
  revision: string,
  input: string
) =>
  jq(
    [
      "-er",
      "--arg",
      "uid",
      uid,
      "--arg",
      "revision",
      revision,
      `
    [.items[] |
    select(.metadata.labels["controller-revision-hash"] != null and
      .metadata.labels["controller-revision-hash"] != $revision and
      any(.metadata.ownerReferences[]?; .controller == true and .kind == "StatefulSet" and .uid == $uid) and
      .metadata.deletionTimestamp == null and
      (any(.status.conditions[]?; .type == "Ready" and .status == "True") | not)) |
    .metadata | [.name, .uid, .resourceVersion] | @tsv] | join("\\n")
  `,
    ],
    input
  );

const runtime = Layer.provideMerge(ProcessLive, NodeServices.layer);

export const deployerExitCode = <A, E, R>(program: Effect.Effect<A, E, R>) =>
  program.pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        error instanceof ExitCode
          ? Effect.succeed(error.code)
          : err(
              `${error instanceof Error ? error.message : String(error)}\n`
            ).pipe(Effect.as(1)),
      onSuccess: () => Effect.succeed(0),
    })
  );

export const runMain = <E>(
  url: string,
  program: Effect.Effect<
    unknown,
    E,
    Process | ChildProcessSpawner | FileSystem
  >,
  main?: boolean
) => {
  if (!(
    main ??
    (process.argv[1] !== undefined &&
      url === pathToFileURL(realpathSync(process.argv[1])).href)
  )) {
    return;
  }
  NodeRuntime.runMain(
    deployerExitCode(program).pipe(
      Effect.provide(runtime),
      Effect.tap((code) =>
        Effect.sync(() => {
          if (code !== 0) {
            process.exitCode = code;
          }
        })
      )
    )
  );
};
