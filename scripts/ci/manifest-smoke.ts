import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import {
  Console,
  Context,
  Data,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  sandboxJobFixtureRbac,
  sandboxJobProbePassed,
  sandboxJobProbes,
} from "../../deploy/policies/sandbox-job-fixtures.ts";
import {
  canaryProbes,
  canaryYaml,
  permissionProbes,
} from "./manifest-smoke-fixtures.ts";
import { checkRbacGraph } from "./manifest-smoke-rbac.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// Matches production k3s; digest from the Kind v0.33.0 release notes.
const KIND_NODE =
  "kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed";
const KUBE_MINOR = "1.36";
const MINOR = /^v(?<minor>\d+\.\d+)/u;
const APPLY = [
  "apply",
  "--server-side",
  "--field-manager=manifest-smoke",
  "-f",
  "-",
];
const CANARY_LOGS = [
  "logs",
  "-n",
  "sandbox",
  "-l",
  "app=manifest-smoke-canary",
  "--tail=-1",
];
const WATCHED_DEPLOYMENTS = [
  "get",
  "deployments",
  "-n",
  "agents",
  "-o",
  "wide",
];
const VERSION = Schema.fromJsonString(
  Schema.Struct({ gitVersion: Schema.String })
);
const KIND_DELETE_TIMEOUT = "30 seconds";

class SmokeFailure extends Data.TaggedError("SmokeFailure")<{
  readonly code: number;
  readonly message: string;
}> {}

const fail = (message: string, code = 1) => new SmokeFailure({ code, message });

interface KindResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export interface SmokeToolService {
  readonly hasExecutable: (command: string) => Effect.Effect<boolean>;
  readonly kind: (
    args: readonly string[],
    kubeconfig?: string
  ) => Effect.Effect<KindResult>;
}

export const SmokeTools = Context.Service<SmokeToolService>(
  "homelab/ManifestSmokeTools"
);

const executable = Effect.fnUntraced(
  function* executable(file: string) {
    const inaccessible = () => fail(`cannot access ${file}`);
    const info = yield* Effect.tryPromise({
      catch: inaccessible,
      try: () => stat(file),
    });
    if (!info.isFile()) {
      return false;
    }
    yield* Effect.tryPromise({
      catch: inaccessible,
      try: () => access(file, constants.X_OK),
    });
    return true;
  },
  Effect.orElseSucceed(() => false)
);

const toolsLive = Layer.effect(
  SmokeTools,
  Effect.gen(function* toolsLive() {
    const spawner = yield* ChildProcessSpawner;
    return SmokeTools.of({
      hasExecutable: (command) =>
        Effect.all(
          (process.env.PATH ?? "")
            .split(path.delimiter)
            .map((dir) => executable(path.resolve(ROOT, dir, command))),
          { concurrency: "unbounded" }
        ).pipe(Effect.map((found) => found.some(Boolean))),
      kind: (args, kubeconfig) => {
        const command = ChildProcess.make("kind", args, {
          cwd: ROOT,
          env: kubeconfig === undefined ? {} : { KUBECONFIG: kubeconfig },
          extendEnv: true,
          forceKillAfter: "2 seconds",
          stderr: "ignore",
        });
        return Effect.scoped(
          Effect.gen(function* kind() {
            const handle = yield* spawner.spawn(command);
            return yield* Effect.all(
              {
                exitCode: handle.exitCode,
                stdout: handle.stdout.pipe(
                  Stream.decodeText(),
                  Stream.mkString
                ),
              },
              { concurrency: "unbounded" }
            );
          })
        ).pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "" })));
      },
    });
  })
);

const removeCluster = (
  tools: SmokeToolService,
  cluster: string,
  kubeconfig: string
) =>
  tools
    .kind(["delete", "cluster", "--name", cluster], kubeconfig)
    .pipe(Effect.timeoutOption(KIND_DELETE_TIMEOUT), Effect.asVoid);

interface KubectlOptions {
  readonly stdin?: string;
  readonly timeoutMs?: number;
}

const kubeClient = (
  processService: Process["Service"],
  config: { kubeconfig?: string }
) => {
  const run = (args: readonly string[], options: KubectlOptions = {}) =>
    Effect.suspend(() =>
      processService.run({
        args,
        command: "kubectl",
        cwd: ROOT,
        env:
          config.kubeconfig === undefined
            ? {}
            : { KUBECONFIG: config.kubeconfig },
        maxOutputBytes: 32 * 1024 * 1024,
        stdin: options.stdin,
        timeoutMs: options.timeoutMs ?? 120_000,
      })
    );
  const read = Effect.fnUntraced(function* read(
    args: readonly string[],
    options: KubectlOptions & { readonly failure?: string } = {}
  ) {
    const result = yield* run(args, options).pipe(
      Effect.mapError((error) => fail(options.failure ?? error.message))
    );
    if (result.stderr) {
      yield* Console.error(result.stderr.trimEnd());
    }
    if (result.exitCode !== 0) {
      return yield* fail(
        options.failure ??
          `kubectl ${args.slice(0, 2).join(" ")} exited with code ${
            result.exitCode
          }`,
        options.failure === undefined ? result.exitCode : 1
      );
    }
    return result.stdout;
  });
  const bestEffort = (args: readonly string[], options: KubectlOptions = {}) =>
    run(args, options).pipe(
      Effect.orElseSucceed(() => ({ exitCode: 1, stderr: "", stdout: "" }))
    );
  return { bestEffort, read };
};

type KubeClient = ReturnType<typeof kubeClient>;

const dumpDiagnostics = Effect.fnUntraced(function* dumpDiagnostics(
  kube: KubeClient
) {
  const get = (args: readonly string[]) =>
    kube.bestEffort(args, { timeoutMs: 5000 });
  yield* Console.error("----- events (last 60) -----");
  const events = (yield* get([
    "get",
    "events",
    "-A",
    "--sort-by=.lastTimestamp",
  ])).stdout;
  yield* Console.error(events.trimEnd().split("\n").slice(-60).join("\n"));
  yield* Console.error("----- pods not Running/Completed -----");
  const pods = (yield* get(["get", "pods", "-A", "-o", "wide"])).stdout;
  yield* Console.error(
    pods
      .trimEnd()
      .split("\n")
      .filter((line, index) => {
        const [status] = line.trim().split(/\s+/u).slice(3, 4);
        return index === 0 || (status !== "Running" && status !== "Completed");
      })
      .join("\n")
  );
  yield* Console.error("----- smoke canary Job -----");
  for (const args of [
    ["describe", "job", "manifest-smoke-canary", "-n", "sandbox"],
    [
      "get",
      "pods",
      "-n",
      "sandbox",
      "-l",
      "app=manifest-smoke-canary",
      "-o",
      "wide",
    ],
    CANARY_LOGS,
    WATCHED_DEPLOYMENTS,
  ]) {
    if (args === WATCHED_DEPLOYMENTS) {
      yield* Console.error("----- watched deployments -----");
    }
    const { stdout, stderr } = yield* get(args);
    if (stdout) {
      yield* Console.error(stdout.trimEnd());
    }
    if (stderr) {
      yield* Console.error(stderr.trimEnd());
    }
  }
});

const documents = (yaml: string) =>
  yaml.split(/^---\n/mu).filter((doc) => doc.trim());
const combineDocuments = (docs: readonly string[]) =>
  docs.map((doc) => `---\n${doc}${doc.endsWith("\n") ? "" : "\n"}`).join("");
const kindOf = (doc: string) =>
  /^kind:\s*(?<kind>\S+)/mu.exec(doc)?.groups?.kind;

const renderManifests = Effect.fnUntraced(function* renderManifests(
  kube: KubeClient
) {
  const render = (base: string) =>
    kube.read(["kustomize", base], { failure: `kustomize build: ${base}` });
  const root = documents(yield* render("clusters/home/base"));
  let crds = "";
  let crdCount = 0;
  for (const base of [
    "deploy/eso/base",
    "deploy/cnpg/base",
    "deploy/plugin-barman-cloud/base",
  ]) {
    const docs = documents(yield* render(base));
    const kept = docs.filter(
      (doc) => kindOf(doc) === "CustomResourceDefinition"
    );
    crds += combineDocuments(kept);
    crdCount += kept.length;
    yield* Console.error(
      `  ${base}: kept ${kept.length} CRDs, skipped ${
        docs.length - kept.length
      } other docs (controller is external)`
    );
  }
  const submitted = [];
  for (const doc of root) {
    if (kindOf(doc) === "ClusterImagePolicy") {
      const name = /^ {2}name:\s*(?<name>\S+)/mu.exec(doc)?.groups?.name ?? "";
      yield* Console.error(
        `SKIP: ClusterImagePolicy ${
          name
        } — policy-controller (cosign) is helm-installed in production; CRD not vendored, webhook external`
      );
    } else {
      submitted.push(doc);
    }
  }
  const docCount = submitted.length;
  yield* Console.log(
    `  rendered ${docCount} objects; ${crdCount} vendored CRDs`
  );
  return { crdCount, crds, docCount, yaml: combineDocuments(submitted) };
});

const retargetApi = Effect.fnUntraced(function* retargetApi(
  kube: KubeClient,
  yaml: string
) {
  const fs = yield* FileSystem.FileSystem;
  const node = yield* fs.readFileString(
    path.join(ROOT, "clusters/home/node/node.yaml")
  );
  const prodNode = /^ {2}ip: *(?<ip>.*)$/mu.exec(node)?.groups?.ip ?? "";
  const prodApi = "10.43.0.1";
  const kindNode = (yield* kube.read([
    "get",
    "endpointslices",
    "-n",
    "default",
    "-l",
    "kubernetes.io/service-name=kubernetes",
    "-o",
    "jsonpath={.items[0].endpoints[0].addresses[0]}",
  ])).trimEnd();
  const kindApi = (yield* kube.read([
    "get",
    "service",
    "kubernetes",
    "-n",
    "default",
    "-o",
    "jsonpath={.spec.clusterIP}",
  ])).trimEnd();
  if (!(prodNode && kindNode && kindApi)) {
    return yield* fail(
      `cannot resolve API endpoints (node.yaml '${prodNode}', kind node '${
        kindNode
      }', kind ClusterIP '${kindApi}')`
    );
  }
  // Kind enforces the real NetworkPolicies, so point their API allowances at
  // the disposable cluster's Service and node instead of production's.
  const retargeted = yaml
    .replaceAll(`cidr: ${prodNode}/32`, `cidr: ${kindNode}/32`)
    .replaceAll(`cidr: ${prodApi}/32`, `cidr: ${kindApi}/32`);
  const rules = retargeted.split(`cidr: ${kindNode}/32`).length - 1;
  if (rules === 0) {
    return yield* fail(
      `no NetworkPolicy allowance for the node IP ${prodNode} to retarget`
    );
  }
  yield* Console.log(
    `  API allowances retargeted: ${prodApi} -> ${kindApi}, ${prodNode} -> ${
      kindNode
    } (${rules} rules)`
  );
  return retargeted;
});

const checkPermissions = Effect.fnUntraced(function* checkPermissions(
  kube: KubeClient,
  probes: typeof permissionProbes
) {
  let passed = true;
  for (const [
    account,
    verb,
    resource,
    namespace,
    expected,
    subresource,
  ] of probes) {
    const result = yield* kube.bestEffort([
      "auth",
      "can-i",
      verb,
      resource,
      ...(namespace ? ["-n", namespace] : []),
      ...(subresource ? [`--subresource=${subresource}`] : []),
      `--as=system:serviceaccount:${account}`,
    ]);
    // Namespace-scope warnings belong to stderr. An ordinary denied probe
    // exits 1 but still gives a literal "no"; transport failures give neither.
    const answer = result.stdout.trimEnd().split("\n").at(-1) ?? "";
    const label = subresource ? `${resource}/${subresource}` : resource;
    yield* Console.log(
      `  can-i ${verb.padEnd(8)} ${label.padEnd(16)} as ${account.padEnd(
        34
      )} -> ${answer || result.stderr.trimEnd().split("\n").at(-1)} (expect ${
        expected
      })`
    );
    if (answer !== expected) {
      passed = false;
    }
  }
  return passed;
});

// kubectl implements its own Go-duration deadline (negative means a week);
// don't interrupt a valid operator override with the ordinary process cap.
const waitBudget = (value: string) => {
  const units: Readonly<Record<string, number>> = {
    h: 3_600_000,
    m: 60_000,
    ms: 1,
    ns: 1e-6,
    s: 1000,
    us: 0.001,
    µs: 0.001,
    μs: 0.001,
  };
  const ms = value.startsWith("-")
    ? 604_800_000
    : Array.from(
        value.matchAll(
          /(?<amount>\d+(?:\.\d*)?|\.\d+)(?<unit>ms|us|µs|μs|ns|h|m|s)/gu
        ),
        ({ groups }) =>
          Number(groups?.amount) * (units[groups?.unit ?? ""] ?? 0)
      ).reduce((a, b) => a + b, 0);
  return Math.min(ms + 120_000, 2_147_483_647);
};

const runCanary = Effect.fnUntraced(function* runCanary(
  kube: KubeClient,
  jobWait: string,
  deployWait: string,
  waitDeploy: string
) {
  yield* Console.log(
    "  canary permission probes (the fixture binding must grant and deny exactly)"
  );
  if (!(yield* checkPermissions(kube, canaryProbes))) {
    return yield* fail("canary permission probes failed (see output above)");
  }
  const job = yield* kube.bestEffort(
    [
      "wait",
      "--for=condition=complete",
      "job/manifest-smoke-canary",
      "-n",
      "sandbox",
      `--timeout=${jobWait}`,
    ],
    { timeoutMs: waitBudget(jobWait) }
  );
  if (job.exitCode !== 0) {
    return yield* fail(
      `smoke canary Job did not complete within ${jobWait} (diagnostics below)`
    );
  }
  const logs = yield* kube.bestEffort(CANARY_LOGS);
  yield* Console.log(
    logs.stdout.includes("smoke-canary-token-mounted")
      ? "  ok: canary Job completed; the ServiceAccount token was projected into the container"
      : "  note: canary logs unavailable (fake-node runtime?); Job completion is the enforced check"
  );
  yield* kube.read([
    "delete",
    "job",
    "manifest-smoke-canary",
    "-n",
    "sandbox",
    "--ignore-not-found",
  ]);

  yield* Console.log(
    `  waiting for core public-image Deployments to become Available (max ${
      deployWait
    })`
  );
  const deployments = waitDeploy
    .split(/[,\s]+/u)
    .filter(Boolean)
    .map((name) => `deploy/${name}`);
  if (waitDeploy) {
    const result = yield* kube.bestEffort(
      [
        "wait",
        "--for=condition=available",
        ...deployments,
        "-n",
        "agents",
        `--timeout=${deployWait}`,
      ],
      { timeoutMs: waitBudget(deployWait) }
    );
    if (result.exitCode !== 0) {
      const { stdout, stderr } = yield* kube.bestEffort(WATCHED_DEPLOYMENTS);
      if (stdout) {
        yield* Console.error(stdout.trimEnd());
      }
      if (stderr) {
        yield* Console.error(stderr.trimEnd());
      }
      return yield* fail(
        `core Deployments did not become Available within ${
          deployWait
        } (diagnostics below)`
      );
    }
    yield* Console.log(`  ok: ${waitDeploy} Available`);
  }
});

const checkSandboxJobAdmission = Effect.fnUntraced(
  function* checkSandboxJobAdmission(kube: KubeClient) {
    yield* kube.read(APPLY, { stdin: sandboxJobFixtureRbac });
    const jobProbes = yield* sandboxJobProbes.pipe(
      Effect.mapError(() => fail("could not render sandbox Job fixtures"))
    );
    for (const probe of jobProbes) {
      const result = yield* kube.bestEffort(
        probe.args,
        probe.stdin === undefined ? {} : { stdin: probe.stdin }
      );
      if (!sandboxJobProbePassed(probe, result)) {
        return yield* fail(
          `sandbox Job fixture ${probe.id} returned an unexpected admission result: ${result.stderr.trim() || result.stdout.trim()}`
        );
      }
    }
    yield* Console.log(
      `  ok: ${jobProbes.length} sandbox Job admission fixtures`
    );
  }
);

const reportPrivateImages = Effect.fnUntraced(function* reportPrivateImages(
  kube: KubeClient
) {
  const privateImages = Effect.fnUntraced(function* privateImages(
    resource: string,
    imagePath: string
  ) {
    const { stdout, stderr } = yield* kube.bestEffort([
      "get",
      resource,
      "-A",
      "-o",
      `jsonpath={range .items[*]}{.metadata.namespace}/{.metadata.name}{"\\t"}{${
        imagePath
      }}{"\\n"}{end}`,
    ]);
    if (stderr) {
      yield* Console.error(stderr.trimEnd());
    }
    return stdout
      .split("\n")
      .filter((line) => line.includes("ghcr.io/gwkline/homelab/"))
      .map((line) => line.split("\t")[0]);
  });
  const workloads = yield* privateImages(
    "deployments,statefulsets",
    ".spec.template.spec.containers[*].image"
  );
  yield* Console.log(
    `SKIP: private GHCR images — admitted but not pullable without registry auth: ${
      workloads.join(", ") || "none"
    }`
  );
  const cronjobs = yield* privateImages(
    "cronjobs",
    ".spec.jobTemplate.spec.template.spec.containers[0].image"
  );
  for (const job of cronjobs) {
    yield* Console.log(
      `SKIP: private GHCR images — CronJob ${
        job
      } is admitted but never fired on schedule here`
    );
  }
});

export const runManifestSmoke = (
  env: Readonly<Record<string, string | undefined>>
) =>
  Effect.scoped(
    Effect.gen(function* withSmokeScope() {
      const fs = yield* FileSystem.FileSystem;
      const tools = yield* SmokeTools;
      const cluster = env.SMOKE_KIND_CLUSTER || "manifest-smoke";
      const reuse = env.SMOKE_REUSE === "1";
      const keep = env.SMOKE_KEEP === "1";
      const config: { kubeconfig?: string } = {};
      let created = false;
      const workdir = yield* fs.makeTempDirectoryScoped({
        directory: env.TMPDIR || undefined,
        prefix: "manifest-smoke.",
      });
      const kube = kubeClient(yield* Process, config);

      yield* Effect.gen(function* smokeSteps() {
        yield* Console.log("==> [1/7] preconditions");
        if (!(yield* tools.hasExecutable("kubectl"))) {
          return yield* fail("kubectl not found");
        }
        if (reuse) {
          const probe = yield* kube.bestEffort([
            "get",
            "namespace",
            "kube-system",
          ]);
          if (probe.exitCode !== 0) {
            return yield* fail(
              "SMOKE_REUSE=1 but kubectl cannot reach a cluster"
            );
          }
          yield* Console.log("  reusing current kubectl context");
        } else {
          for (const binary of ["docker", "kind"]) {
            if (!(yield* tools.hasExecutable(binary))) {
              return yield* fail(`${binary} not found (or set SMOKE_REUSE=1)`);
            }
          }
        }

        yield* Console.log("==> [2/7] rendering the normal manifest set");
        const manifests = yield* renderManifests(kube);

        yield* Console.log(
          `==> [3/7] disposable kind cluster (v${
            KUBE_MINOR
          }.x API server, matching production k3s)`
        );
        if (!reuse) {
          const existing = yield* tools.kind(["get", "clusters"]);
          if (existing.stdout.split(/\r?\n/u).includes(cluster)) {
            // kind-action has already configured kubectl and owns teardown.
            yield* Console.log(`  reusing pre-created kind cluster ${cluster}`);
          } else {
            const kubeconfig = path.join(workdir, "kubeconfig");
            config.kubeconfig = kubeconfig;
            yield* removeCluster(tools, cluster, kubeconfig);
            const result = yield* tools.kind(
              [
                "create",
                "cluster",
                "--name",
                cluster,
                "--image",
                env.SMOKE_KIND_NODE || KIND_NODE,
                "--wait",
                "180s",
              ],
              kubeconfig
            );
            if (result.exitCode !== 0) {
              return yield* fail("kind create cluster failed");
            }
            created = true;
          }
        }
        const version = yield* kube.bestEffort(["get", "--raw", "/version"]);
        if (version.stderr) {
          yield* Console.error(version.stderr.trimEnd());
        }
        const { gitVersion } = yield* Schema.decodeEffect(VERSION)(
          version.stdout
        ).pipe(Effect.orElseSucceed(() => ({ gitVersion: "" })));
        const minor = MINOR.exec(gitVersion)?.groups?.minor ?? gitVersion;
        if (minor !== KUBE_MINOR) {
          return yield* fail(
            `API server is v${minor}.x; the pinned node image must be v${
              KUBE_MINOR
            }.x (production k3s)`
          );
        }
        yield* Console.log(`  cluster up: API server ${gitVersion}`);
        const retargeted = yield* retargetApi(kube, manifests.yaml);

        yield* Console.log(
          `==> [4/7] submitting ${manifests.docCount} objects + ${
            manifests.crdCount
          } CRDs to the real API server`
        );
        yield* kube.read(APPLY, {
          failure: "vendored CRD apply failed (see kubectl error above)",
          stdin: manifests.crds,
        });
        yield* kube.read(APPLY, {
          failure: "manifest apply failed (see kubectl error above)",
          stdin: retargeted,
        });
        yield* Console.log(
          "SKIP: ESO controller — only its vendored CRDs are installed, so ExternalSecret/ClusterSecretStore specs are schema-validated; the controller and the 1Password sync stay external (no token Secret exists)"
        );
        yield* Console.log(
          "SKIP: CNPG operator — only its vendored CRDs are installed; postgres pods need the operator and storage, so the Cluster is not waited on"
        );
        yield* Console.log(
          "SKIP: tailscale operator — helm-installed in production against the tailnet; only its rendered Namespace/ExternalSecret are submitted (LoadBalancer Services stay pending)"
        );

        yield* Console.log(
          "==> [5/7] runtime RBAC integrity (roleRef targets + referenced ServiceAccounts)"
        );
        if (!(yield* checkRbacGraph(kube.read))) {
          return yield* fail(
            "RBAC integrity check failed (see BROKEN/MISSING lines above)"
          );
        }

        yield* Console.log(
          "  applying the sandbox canary Job (purpose-built smoke fixture)"
        );
        yield* kube.read(
          [
            "apply",
            "-f",
            "-",
            "--as=manifest-smoke-operator",
            "--as-group=system:masters",
          ],
          { stdin: canaryYaml }
        );

        yield* Console.log(
          "==> [6/7] ServiceAccount permission probes (kubectl auth can-i)"
        );
        if (!(yield* checkPermissions(kube, permissionProbes))) {
          return yield* fail("permission probes failed (see output above)");
        }

        yield* Console.log("==> [7/7] runtime fixtures");
        yield* checkSandboxJobAdmission(kube);
        yield* runCanary(
          kube,
          env.SMOKE_JOB_WAIT || "180s",
          env.SMOKE_DEPLOY_WAIT || "300s",
          env.SMOKE_WAIT_DEPLOY || "kube-state-metrics"
        );
        yield* reportPrivateImages(kube);
        yield* Console.log(
          `PASS: rendered manifests admitted by a real v${
            KUBE_MINOR
          }.x API server; RBAC integrity, permission probes, and the sandbox canary Job all hold`
        );
      }).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* cleanupSmoke() {
            if (Exit.isFailure(exit)) {
              yield* dumpDiagnostics(kube);
            }
            if (keep) {
              yield* Console.log("==> SMOKE_KEEP=1 — kept the cluster");
            } else if (created && config.kubeconfig) {
              yield* Console.log(
                `==> deleting disposable kind cluster ${cluster}`
              );
              yield* removeCluster(tools, cluster, config.kubeconfig);
            }
          })
        )
      );
    })
  );

if (import.meta.main) {
  const layer = Layer.mergeAll(
    NodeServices.layer,
    Layer.merge(ProcessLive, toolsLive).pipe(Layer.provide(NodeServices.layer))
  );
  NodeRuntime.runMain(
    runManifestSmoke(process.env).pipe(
      Effect.provide(layer),
      Effect.matchEffect({
        onFailure: (error) =>
          Console.error(`FAIL: ${error.message}`).pipe(
            Effect.andThen(
              Effect.sync(() => {
                process.exitCode =
                  error instanceof SmokeFailure ? error.code : 1;
              })
            )
          ),
        onSuccess: () => Effect.void,
      })
    )
  );
}
