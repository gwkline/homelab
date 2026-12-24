import * as Kubernetes from "@alchemy.run/kubernetes";
import * as Alchemy from "alchemy";
import { Config, Effect, Option } from "effect";

import { fromCaller } from "./src/objects.ts";
import { bootstrap } from "./src/stack.ts";

// Kept equal to scripts/ci/manifest-smoke.ts: the production Kubernetes minor.
const KIND_NODE =
  "kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed";

const program = Effect.gen(function* homelabBootstrap() {
  const localName = yield* Config.option(
    Config.String("BOOTSTRAP_LOCAL_CLUSTER")
  );
  const kubeconfig = fromCaller(
    yield* Config.String("KUBECONFIG"),
    yield* Config.String("INIT_CWD").pipe(Config.withDefault("."))
  );
  if (Option.isNone(localName)) {
    yield* bootstrap(Kubernetes.KubeConfig({ path: kubeconfig }));
    return { target: kubeconfig };
  }
  const local = yield* Kubernetes.LocalCluster("local", {
    kubeconfig,
    name: localName.value,
    nodeImage: KIND_NODE,
    registryPort: 0,
  });
  yield* bootstrap(local.connection);
  return { target: localName.value };
});

// State is a local file: the cluster this builds is where any shared state
// store would have to live.
// slop: alchemy loads the stack as the default export
export default Alchemy.Stack(
  "homelab-bootstrap",
  { providers: Kubernetes.providers(), state: Alchemy.localState() },
  program.pipe(Effect.orDie)
);
