// Generates the kind seed manifests from the fixture world's catalog:
// one source of truth — the same catalog the fake HTTP servers serve
// (SP-15/SP-16) — rendered as real objects a kind cluster can run.
// The world's machines are NOT faked here: in a kind cluster the nodes
// are real, so only namespaces and pods are seeded, with the catalog's
// names so fold output and screenshots look like the fixture world.
// The seed files are committed; rerun this when the catalog changes:
//   node --experimental-strip-types packages/fixtures/kind/gen-seed.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import url from "node:url";

const { NAMESPACES, PODS } = await import(
  url.pathToFileURL(
    url.fileURLToPath(new URL("../src/catalog.ts", import.meta.url))
  ).href
);

const out = (name, body) => {
  const file = url.fileURLToPath(new URL(`seed/${name}`, import.meta.url));
  writeFileSync(file, body);
  // The drift guard compares this file byte-for-byte with what CI
  // regenerates, and the format gate requires the repo's formatting —
  // both hold only if the generator formats its own output, the
  // gen.mjs precedent. A hand-format step here would make the
  // committed seed drift from a raw regeneration.
  execFileSync("npx", ["oxfmt", file], { stdio: "ignore" });
};

mkdirSync(url.fileURLToPath(new URL("seed", import.meta.url)), {
  recursive: true,
});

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
out("namespaces.yaml", `${namespaceYaml}\n`);

// The catalog's pods as bare pods. A kind node runs them as real
// containers: the long-lived ones sleep, the done job exits zero, and
// crashy exits one so the API server reports CrashLoopBackOff — the
// real thing, not a label pretending to be it.
// One pod's container command: the long-lived sleep, the done job
// exits zero, crashy exits one so the kubelet reports CrashLoopBackOff.
const commandOf = (pod) => {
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
out("pods.yaml", `${podYaml}\n`);

// The api-denied scenario's identity: a ServiceAccount whose Role
// grants nothing, so a client speaking as it is refused where the
// console's real viewer is not.
out(
  "rbac-denied.yaml",
  `apiVersion: v1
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
`
);

console.log("seed written to packages/fixtures/kind/seed/");
