// Applies the bootstrap stack and then the whole app set, deployer targets
// included, to a disposable Kind cluster. It deploys again with no state for the
// objects already there, and deletes the cluster. Kind has no GPU, NAS or the
// node's host paths, so this proves the API server accepts the objects, not that
// their pods roll out.
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { runCommand, withKind } from "@homelab/bootstrap-iac/kind";
import type { KindCluster } from "@homelab/bootstrap-iac/kind";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer, Schema } from "effect";

import { renderApps } from "./stack.ts";

const workspace = fileURLToPath(new URL("../", import.meta.url));
const bootstrapWorkspace = fileURLToPath(
  new URL("../../bootstrap-iac/", import.meta.url)
);
const Live = Layer.provideMerge(ProcessLive, NodeServices.layer);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const alchemy = (
  cwd: string,
  env: NodeJS.ProcessEnv,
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
      stage,
      "--yes",
      "--no-input",
    ],
    { cwd, env }
  );

const check = Effect.fnUntraced(function* check(cluster: KindCluster) {
  const items = (yield* renderApps({ includeDeployerTargets: true })).flat();
  const input = yield* encodeJson(
    yield* Schema.decodeUnknownEffect(Schema.Json)({
      apiVersion: "v1",
      items,
      kind: "List",
    })
  );
  for (const args of [
    ["get", "-o", "name"],
    [
      "apply",
      "--server-side",
      "--dry-run=server",
      "--field-manager=alchemy",
      "--force-conflicts",
    ],
  ]) {
    yield* runCommand("kubectl", [...args, "-f", "-"], { ...cluster, input });
  }
});

export const verify = Effect.fnUntraced(function* verify(
  env: NodeJS.ProcessEnv,
  pid: number
) {
  const cluster = env["BOOTSTRAP_LOCAL_CLUSTER"] || "apps-iac";
  const bootstrapStage = `verify-${pid}`;
  // Each app stage has its own state, so the second one starts with none.
  const appStages: string[] = [];
  const deployApps = (kind: KindCluster, stage: string) => {
    appStages.push(stage);
    return alchemy(workspace, kind.env, stage, "deploy", "--force").pipe(
      Effect.andThen(check(kind))
    );
  };
  yield* withKind(
    {
      acquire: (kind) =>
        alchemy(bootstrapWorkspace, kind.env, bootstrapStage, "deploy"),
      cluster,
      cwd: workspace,
      env: {
        ...env,
        ALCHEMY_TELEMETRY_DISABLED: "1",
        APPS_IMAGE_DIGESTS: undefined,
        APPS_INCLUDE_DEPLOYER_TARGETS: "true",
        APPS_ONLY_KINDS: undefined,
        BOOTSTRAP_LOCAL_CLUSTER: cluster,
      },
      keep: env["BOOTSTRAP_KEEP"] === "1",
      release: (kind) =>
        Effect.gen(function* () {
          for (const stage of appStages) {
            yield* alchemy(workspace, kind.env, stage, "destroy");
          }
          yield* alchemy(
            bootstrapWorkspace,
            kind.env,
            bootstrapStage,
            "destroy"
          );
        }),
      scratchPrefix: "apps-iac-",
    },
    (kind) =>
      Effect.gen(function* () {
        yield* deployApps(kind, `verify-${pid}`);
        yield* deployApps(kind, `redeploy-${pid}`);
      })
  );
});

const [, entry] = process.argv;
if (
  entry !== undefined &&
  pathToFileURL(realpathSync(entry)).href === import.meta.url
) {
  NodeRuntime.runMain(
    verify(process.env, process.pid).pipe(Effect.provide(Live))
  );
}
