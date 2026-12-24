import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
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

type Options = Pick<CommandSpec, "cwd" | "stdin">;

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
const decodeObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject)
);
const decodeItems = Schema.decodeUnknownEffect(Schema.Array(Schema.JsonObject));
const decodeJsonObject = Schema.decodeUnknownEffect(Schema.JsonObject);
const decodeOptionalObject = Schema.decodeUnknownEffect(
  Schema.NullOr(Schema.JsonObject)
);
const encodeObject = Schema.encodeEffect(
  Schema.fromJsonString(Schema.JsonObject)
);
const encodeManifest = Schema.encodeEffect(
  Schema.fromJsonString(Schema.JsonObject, { space: 2 })
);
const annotations = (metadata: Schema.JsonObject) =>
  decodeOptionalObject(metadata.annotations ?? null);

const decorateWorkload = Effect.fnUntraced(function* decorateWorkload(
  revision: string,
  object: Schema.JsonObject
) {
  if (object.kind !== "Deployment" && object.kind !== "StatefulSet") {
    return object;
  }
  const metadata = yield* decodeJsonObject(object.metadata);
  const spec = yield* decodeJsonObject(object.spec);
  const existing = yield* annotations(metadata);
  const { creationTimestamp: _creationTimestamp, ...intentMetadata } = metadata;
  const { template: _template, ...intentSpec } = spec;
  const { status: _status, ...rest } = object;
  const intent = yield* encodeObject({
    ...rest,
    metadata: intentMetadata,
    spec: intentSpec,
  });
  return {
    ...object,
    metadata: {
      ...metadata,
      annotations: {
        ...existing,
        [RevisionAnnotation]: revision,
        [IntentAnnotation]: intent,
      },
    },
  };
});

export const deployerObjects = Effect.fnUntraced(
  function* deployerObjects(revision: string, input: string) {
    const items: Schema.JsonObject[] = [];
    // kubectl's JSON printer starts each top-level object on its own unindented line.
    const documents =
      input.trim() === "" ? [] : input.trim().split(/\n(?=\{)/u);
    for (const document of documents) {
      const object = yield* decodeObject(document);
      const objects =
        object.kind === "List" ? yield* decodeItems(object.items) : [object];
      for (const item of objects) {
        items.push(yield* decorateWorkload(revision, item));
      }
    }
    // oxlint-disable-next-line sort-keys -- Keep the pinned manifest's serialization stable.
    const stdout = yield* encodeManifest({
      apiVersion: "v1",
      kind: "List",
      items,
    });
    return {
      exitCode: 0,
      stderr: "",
      stdout: `${stdout}\n`,
    };
  },
  Effect.orElseSucceed(() => ({
    exitCode: 4,
    stderr: "cannot parse rendered objects from kubectl\n",
    stdout: "",
  }))
);

const rolloutTemplate = Effect.fnUntraced(function* rolloutTemplate(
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
    const next = isDeepStrictEqual(good?.template ?? null, pod)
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
  program: Effect.Effect<unknown, E, Process | ChildProcessSpawner | FileSystem>
) => {
  if (
    process.argv[1] === undefined ||
    url !== pathToFileURL(realpathSync(process.argv[1])).href
  ) {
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
