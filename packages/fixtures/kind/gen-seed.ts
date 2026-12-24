// Generates the kind seed manifests from the fixture world's catalog:
// one source of truth — the same catalog the fake HTTP servers serve
// (SP-15/SP-16) — rendered as real objects a kind cluster can run.
// The world's machines are NOT faked here: in a kind cluster the nodes
// are real, so only namespaces and pods are seeded, with the catalog's
// names so fold output and screenshots look like the fixture world.
// The seed files are committed; rerun this when the catalog changes:
//   node --experimental-strip-types packages/fixtures/kind/gen-seed.ts
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { NAMESPACES, PODS } from "../src/catalog.ts";
import type { FixturePod } from "../src/types.ts";

// Namespaces from the catalog with their Pod Security labels. Kind
// owns kube-system, and the catalog's kube-system values match the
// Kubernetes defaults, so it is not re-applied.
const namespaceYaml = NAMESPACES.filter((ns) => ns.name !== "kube-system")
  .map((ns) => {
    const labels = Object.entries(ns.podSecurity)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => `    pod-security.kubernetes.io/${key}: ${value}`)
      .join("\n");
    return `apiVersion: v1
kind: Namespace
metadata:
  name: ${ns.name}
  labels:
${labels}
`;
  })
  .join("\n---\n");

// The catalog's pods as bare pods. A kind node runs them as real
// containers: the long-lived ones sleep, the done job exits zero, and
// crashy exits one so the API server reports CrashLoopBackOff — the
// real thing, not a label pretending to be it.
// One pod's container command: the long-lived sleep, the done job
// exits zero, crashy exits one so the kubelet reports CrashLoopBackOff.
const commandOf = (pod: FixturePod) => {
  if (pod.name === "crashy") {
    return "exit 1";
  }
  if (pod.phase === "Succeeded") {
    return "exit 0";
  }
  return "sleep infinity";
};

const podYaml = PODS.map((pod) => {
  const body = commandOf(pod);
  // A bare pod restarts on ANY exit by default, so a done job would
  // run its "exit 0" forever and never report Succeeded — the done
  // pod alone opts out of restarting.
  const restart = pod.phase === "Succeeded" ? "  restartPolicy: Never\n" : "";
  return `apiVersion: v1
kind: Pod
metadata:
  name: ${pod.name}
  namespace: ${pod.namespace}
  labels:
    seeded-by: console-e2e
spec:
${restart}  containers:
  - name: main
    image: busybox:1.37
    command: ["/bin/sh", "-c", ${JSON.stringify(body)}]
    securityContext:
      allowPrivilegeEscalation: false
      capabilities:
        drop: ["ALL"]
      runAsNonRoot: true
      runAsUser: 1000
      seccompProfile:
        type: RuntimeDefault
`;
}).join("\n---\n");

// The api-denied scenario's identity: a ServiceAccount whose Role
// grants nothing, so a client speaking as it is refused where the
// console's real viewer is not.
const deniedYaml = `apiVersion: v1
kind: ServiceAccount
metadata:
  name: console-denied
  namespace: sandbox
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: console-denied-nothing
  namespace: sandbox
rules: []
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: console-denied
  namespace: sandbox
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: console-denied-nothing
subjects:
- kind: ServiceAccount
  name: console-denied
  namespace: sandbox
`;

class SeedFormatterError extends Schema.TaggedError<
  SeedFormatterError,
  { readonly brand: unique symbol }
>()("SeedFormatterError", { message: Schema.String }) {}

const generate = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  const seed = path.join(import.meta.dirname, "seed");
  yield* fs.makeDirectory(seed, { recursive: true });

  // The drift and format gates both compare the formatted output.
  for (const [name, body] of [
    ["namespaces.yaml", `${namespaceYaml}\n`],
    ["pods.yaml", `${podYaml}\n`],
    ["rbac-denied.yaml", deniedYaml],
  ] as const) {
    const file = path.join(seed, name);
    yield* fs.writeFileString(file, body);
    const code = yield* spawner.exitCode(
      ChildProcess.make("npx", ["oxfmt", file], {
        stderr: "ignore",
        stdout: "ignore",
      })
    );
    if (code !== 0) {
      return yield* new SeedFormatterError({
        message: `oxfmt exited with code ${code}: ${file}`,
      });
    }
  }

  yield* Console.log("seed written to packages/fixtures/kind/seed/");
});

NodeRuntime.runMain(generate.pipe(Effect.provide(NodeServices.layer)));
