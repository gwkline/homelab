import path from "node:path";

import * as Kubernetes from "@alchemy.run/kubernetes";
import * as Alchemy from "alchemy";
import { Config, Effect, Schema } from "effect";

import { onlyKindsConfig } from "./src/config.ts";
import { ImageDigests } from "./src/objects.ts";
import { apps } from "./src/stack.ts";

const program = Effect.gen(function* homelabApps() {
  const kubeconfig = path.resolve(
    yield* Config.String("INIT_CWD").pipe(Config.withDefault(".")),
    yield* Config.String("KUBECONFIG")
  );
  const includeDeployerTargets = yield* Config.Boolean(
    "APPS_INCLUDE_DEPLOYER_TARGETS"
  ).pipe(Config.withDefault(false));
  const includeExtras = yield* Config.Boolean("APPS_INCLUDE_EXTRAS").pipe(
    Config.withDefault(false)
  );
  const imageDigests = yield* Config.schema(
    Schema.fromJsonString(ImageDigests),
    "APPS_IMAGE_DIGESTS"
  ).pipe(Config.withDefault({}));
  const onlyKinds = yield* onlyKindsConfig;
  yield* apps(Kubernetes.KubeConfig({ path: kubeconfig }), {
    imageDigests,
    includeDeployerTargets,
    includeExtras,
    onlyKinds,
  });
  return { target: kubeconfig };
});

// slop: alchemy loads the stack as the default export
export default Alchemy.Stack(
  "homelab-apps",
  { providers: Kubernetes.providers(), state: Alchemy.localState() },
  program.pipe(Effect.orDie)
);
