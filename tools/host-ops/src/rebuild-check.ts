import path from "node:path";

import { Process } from "@homelab/process/process";
import { Clock, Config, Effect, Result } from "effect";
import { FileSystem } from "effect/FileSystem";

import type { CliOutcome, HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";
import { HttpProbe } from "./http-probe.ts";
import { evaluateNasBackupDrift } from "./nas-backup-drift.ts";
import {
  extractApiEgressNodeIps,
  extractManifestDrift,
  extractRenderedKeys,
  filterOrphanKinds,
  parseUnownedLiveKeys,
} from "./rebuild-check-parse.ts";
import type { RebuildPhase, RebuildScope } from "./rebuild-check-parse.ts";
import {
  prepareRebuildRouteAudit,
  RETIRED_ROUTE_KEYS,
} from "./rebuild-route-audit.ts";
import { K3S_VERSION } from "./versions.ts";

const HOMELAB_NS = ["agents", "sandbox", "work", "database"] as const;
const EXTRA_BASES = [
  "deploy/eso/base",
  "deploy/cnpg/base",
  "deploy/cert-manager/base",
  "deploy/plugin-barman-cloud/base",
  "deploy/operator-policies/base",
  "deploy/knowledge/base",
  "deploy/chat-model/base",
  "deploy/executor/base",
] as const;
const DEPLOYER_MAX_AGE_SECS = 540;
const KUBECTL_TIMEOUT_MS = 120_000;

// Never ready on a fresh cluster until a human delivers its model.
const AWAITS_OPERATOR: Readonly<Record<string, string>> = {
  "Deployment/email-agent/email-classifier":
    "needs its model (deploy/email-classifier/README.md)",
};

// Its 1Password item is optional and every consumer starts without the Secret.
const OPTIONAL_EXTERNAL_SECRET = "ExternalSecret/agents/knowledge-search-token";

interface HttpsTarget {
  readonly ingress: string;
  readonly namespace: string;
  readonly path: string;
  readonly required: boolean;
}

const HTTPS_TARGETS: readonly HttpsTarget[] = [
  { ingress: "t3code-0", namespace: "agents", path: "/", required: true },
  { ingress: "console", namespace: "agents", path: "/", required: true },
  { ingress: "work-t3code-0", namespace: "work", path: "/", required: false },
  {
    ingress: "knowledge",
    namespace: "agents",
    path: "/healthz",
    required: false,
  },
];

interface CheckRecorder {
  readonly bad: (message: string) => void;
  readonly failCount: () => number;
  readonly line: (message: string) => void;
  readonly lines: () => readonly string[];
  readonly ok: (message: string) => void;
  readonly warn: (message: string) => void;
}

const makeRecorder = (): CheckRecorder => {
  const out: string[] = [];
  let failures = 0;
  return {
    bad: (message) => {
      failures += 1;
      out.push(`  FAIL: ${message}`);
    },
    failCount: () => failures,
    line: (message) => {
      out.push(message);
    },
    lines: () => out,
    ok: (message) => {
      out.push(`  ok: ${message}`);
    },
    warn: (message) => {
      out.push(`  WARN: ${message}`);
    },
  };
};

const runKubectl = (
  args: readonly string[],
  cwd: string,
  timeoutMs = KUBECTL_TIMEOUT_MS
) =>
  Effect.gen(function* runKubectlProgram() {
    const proc = yield* Process;
    return yield* proc
      .run({ args: [...args], command: "kubectl", cwd, timeoutMs })
      .pipe(
        Effect.orElseSucceed(() => ({
          command: "kubectl" as const,
          exitCode: 127,
          stderr: "kubectl could not be started",
          stdout: "",
        }))
      );
  });

const checkNodes = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkNodesProgram() {
    rec.line("== nodes: Ready, no pressure, kubelet matches the pin ==");
    const res = yield* runKubectl(
      [
        "get",
        "nodes",
        "-o",
        'jsonpath={range .items[*]}{.metadata.name}{" "}{.status.nodeInfo.kubeletVersion}{" ,"}{range .status.conditions[*]}{.type}={.status}{","}{end}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (res.exitCode !== 0) {
      rec.bad("cannot list nodes");
      return;
    }
    const rows = res.stdout
      .split(/\r?\n/u)
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    if (rows.length === 0) {
      rec.bad("no nodes listed");
    }
    for (const trimmed of rows) {
      const [name = "", ver = "", conds = ""] = trimmed.split(/\s+/u);
      if (ver === K3S_VERSION) {
        rec.ok(`node ${name} kubelet ${ver}`);
      } else {
        rec.bad(
          `node ${name} kubelet ${ver}, pinned ${K3S_VERSION} (see docs/k3s-upgrade-runbook.md)`
        );
      }
      if (conds.includes(",Ready=True,")) {
        rec.ok(`node ${name} Ready`);
      } else {
        rec.bad(`node ${name} not Ready`);
      }
      for (const pressure of [
        "MemoryPressure",
        "DiskPressure",
        "PIDPressure",
      ]) {
        if (conds.includes(`,${pressure}=True,`)) {
          rec.bad(`node ${name} ${pressure}`);
        }
      }
    }
  });

const checkNodeIp = (rec: CheckRecorder, repoRoot: string, home: string) =>
  Effect.gen(function* checkNodeIpProgram() {
    rec.line("== rendered API policy covers every live API endpoint ==");
    const rendered = extractApiEgressNodeIps(home);
    const liveRes = yield* runKubectl(
      [
        "get",
        "endpointslices",
        "-n",
        "default",
        "-l",
        "kubernetes.io/service-name=kubernetes",
        "-o",
        "jsonpath={.items[*].endpoints[*].addresses[*]}",
      ],
      repoRoot
    );
    if (liveRes.exitCode !== 0) {
      rec.bad("cannot read the kubernetes EndpointSlice");
      return;
    }
    const live = liveRes.stdout.trim().split(/\s+/u).filter(Boolean);
    const missing = live.filter((ip) => !rendered.includes(ip));
    if (rendered.length === 0) {
      rec.bad("no API egress server IPs rendered from clusters/home");
    } else if (live.length === 0) {
      rec.bad("the kubernetes EndpointSlice has no addresses");
    } else if (missing.length > 0) {
      rec.bad(
        `API endpoints missing from NetworkPolicy: ${missing.join(", ")} (update clusters/home/node/node.yaml)`
      );
    } else {
      rec.ok(`API policy allows all live endpoints: ${live.join(", ")}`);
    }
  });

const checkManifestConformance = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkManifestConformanceProgram() {
    rec.line("== manifest conformance (kubectl diff) ==");
    const diff = yield* runKubectl(["diff", "-k", "clusters/home"], repoRoot);
    const combined = [diff.stdout, diff.stderr]
      .filter((s) => s.length > 0)
      .join("\n");
    if (diff.exitCode > 1) {
      const tail = combined.split(/\r?\n/u).slice(-20);
      for (const line of tail) {
        rec.line(line);
      }
      rec.bad(`kubectl diff -k clusters/home failed (exit ${diff.exitCode})`);
      return;
    }
    const drift = extractManifestDrift(combined);
    if (drift.length > 0) {
      for (const line of drift.slice(0, 40)) {
        rec.line(line);
      }
      rec.bad("drift: clusters/home");
    } else {
      rec.ok("clusters/home matches the live cluster");
    }
  });

const renderDesired = (
  repoRoot: string,
  home: string,
  homeOk: boolean,
  nasRender: string | undefined
) =>
  Effect.gen(function* renderDesiredProgram() {
    const fs = yield* FileSystem;
    const renderParts = nasRender === undefined ? [home] : [nasRender, home];
    let incomplete = !homeOk;

    for (const base of EXTRA_BASES) {
      const exists = yield* fs
        .exists(path.join(repoRoot, base))
        .pipe(Effect.orElseSucceed(() => false));
      if (!exists) {
        continue;
      }
      const rendered = yield* runKubectl(["kustomize", base], repoRoot);
      if (rendered.exitCode === 0) {
        renderParts.push(rendered.stdout);
      } else {
        incomplete = true;
      }
    }
    return { incomplete, yaml: renderParts.filter(Boolean).join("\n---\n") };
  });

const checkOrphans = (
  rec: CheckRecorder,
  repoRoot: string,
  desired: { readonly incomplete: boolean; readonly yaml: string }
) =>
  Effect.gen(function* checkOrphansProgram() {
    rec.line("== live objects not in the render ==");
    const renderedKeys = extractRenderedKeys(desired.yaml);
    let { incomplete } = desired;

    const apiRes = yield* runKubectl(
      ["api-resources", "--verbs=list", "-o", "name"],
      repoRoot
    );
    const kinds = apiRes.exitCode === 0 ? filterOrphanKinds(apiRes.stdout) : "";
    const fmt =
      'jsonpath={range .items[*]}{.kind}/{.metadata.namespace}/{.metadata.name} {.metadata.ownerReferences[0].kind}{"\\n"}{end}';
    const liveOutputs: string[] = [];

    if (kinds.length > 0) {
      const labelled = yield* runKubectl(
        [
          "get",
          kinds,
          "-A",
          "-l",
          "app.kubernetes.io/part-of=homelab",
          "-o",
          fmt,
        ],
        repoRoot
      );
      if (labelled.exitCode === 0) {
        liveOutputs.push(labelled.stdout);
      } else {
        incomplete = true;
      }
    } else {
      incomplete = true;
    }

    for (const ns of HOMELAB_NS) {
      const nsRes = yield* runKubectl(
        [
          "get",
          "deployments,statefulsets,cronjobs,networkpolicies",
          "-n",
          ns,
          "-o",
          fmt,
        ],
        repoRoot
      );
      if (nsRes.exitCode === 0) {
        liveOutputs.push(nsRes.stdout);
      } else {
        incomplete = true;
      }
    }

    if (incomplete) {
      rec.warn("orphan scan incomplete (render or list failed)");
    }

    const unowned = parseUnownedLiveKeys(liveOutputs.join("\n"));
    const orphans = unowned.filter((key) => !renderedKeys.has(key));
    if (orphans.length > 0) {
      for (const key of orphans) {
        rec.line(
          `    ${key}${RETIRED_ROUTE_KEYS.has(key) ? " (retired identity; see docs/retired-routes-review-plan.md)" : ""}`
        );
      }
      rec.warn("live objects above are not in the render; verify ownership");
    } else {
      rec.ok("no orphans");
    }
  });

const checkNasBackupDrift = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkNasBackupDriftProgram() {
    rec.line("== NAS backup deadlines and restore evidence ==");
    const rendered = yield* runKubectl(
      ["kustomize", "deploy/nas-backup/base"],
      repoRoot
    );
    const cronJobs = yield* runKubectl(
      ["-n", "backup", "get", "cronjobs", "-o", "json"],
      repoRoot
    );
    const jobs = yield* runKubectl(
      ["-n", "backup", "get", "jobs", "-o", "json"],
      repoRoot
    );
    const nowMs = yield* Clock.currentTimeMillis;
    for (const finding of evaluateNasBackupDrift({
      cronJobsJson: cronJobs.exitCode === 0 ? cronJobs.stdout : undefined,
      jobsJson: jobs.exitCode === 0 ? jobs.stdout : undefined,
      nowMs,
      renderedYaml: rendered.exitCode === 0 ? rendered.stdout : undefined,
    })) {
      rec[finding.level](finding.message);
    }
    return rendered.exitCode === 0 ? rendered.stdout : undefined;
  });

const checkRoutes = (
  rec: CheckRecorder,
  repoRoot: string,
  desired: { readonly incomplete: boolean; readonly yaml: string }
) =>
  Effect.gen(function* checkRoutesProgram() {
    rec.line("== exact Ingress Service backends and retired UI selectors ==");
    if (desired.incomplete) {
      rec.warn("unknown: desired route inventory is incomplete");
      return;
    }
    const audit = yield* Effect.result(
      Effect.try({
        catch: () => "unknown: cannot parse desired route inventory",
        try: () => prepareRebuildRouteAudit(desired.yaml),
      })
    );
    if (Result.isFailure(audit)) {
      rec.warn(audit.failure);
      return;
    }
    for (const { key, scope, apps } of audit.success.policies) {
      rec.warn(
        `obsolete_policy_selector: ${key} (${scope})${apps.length > 0 ? `: ${apps.join(", ")}` : ""}`
      );
    }
    const live = yield* runKubectl(
      [
        "get",
        "ingresses,services,pods,endpointslices,statefulsets",
        "-A",
        "-o",
        "json",
      ],
      repoRoot
    );
    if (live.exitCode !== 0) {
      rec.warn("unknown: cannot list live route inventory");
      return;
    }
    const routes = yield* Effect.result(
      Effect.try({
        catch: () => "unknown: cannot parse live route inventory",
        try: () => audit.success.routes(live.stdout),
      })
    );
    if (Result.isFailure(routes)) {
      rec.warn(routes.failure);
      return;
    }
    for (const { status, detail } of routes.success) {
      rec.warn(`${status}: ${detail}`);
    }
    if (routes.success.length === 0 && audit.success.policies.length === 0) {
      rec.ok("no exact backend or retired UI selector findings");
    } else {
      rec.line("  Review findings using docs/retired-routes-review-plan.md");
    }
  });

interface UnreadyWorkload {
  // Why a human step has to happen first; empty when nothing excuses it.
  readonly awaits: string;
  readonly label: string;
  // Depends on a human step, so the manual phase confirms it even once the
  // step looks done.
  readonly manual: boolean;
}

const listWorkloads = (repoRoot: string) =>
  Effect.gen(function* listWorkloadsProgram() {
    const wl = yield* runKubectl(
      [
        "get",
        "deployments,statefulsets",
        "-A",
        "-o",
        'jsonpath={range .items[*]}{.kind}/{.metadata.namespace}/{.metadata.name} {.spec.replicas} {.status.readyReplicas}|{.spec.template.spec.nodeSelector.kubernetes\\.io/hostname}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (wl.exitCode !== 0) {
      return;
    }
    const rows = wl.stdout
      .split(/\r?\n/u)
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    const short = rows.flatMap((row) => {
      const [counts = "", host = ""] = row.split("|");
      const parts = counts.trim().split(/\s+/u);
      const [name = "", wantRaw = "0", readyRaw = "0"] = parts;
      return parts.length >= 2 && Number(readyRaw) < Number(wantRaw)
        ? [{ host, label: `${name} (${Number(readyRaw)}/${wantRaw})`, name }]
        : [];
    });

    let nodes: readonly string[] | undefined;
    if (short.some(({ host }) => host.length > 0)) {
      const res = yield* runKubectl(
        [
          "get",
          "nodes",
          "-o",
          "jsonpath={.items[*].metadata.labels.kubernetes\\.io/hostname}",
        ],
        repoRoot
      );
      if (res.exitCode === 0) {
        nodes = res.stdout.trim().split(/\s+/u);
      }
    }

    const notReady: readonly UnreadyWorkload[] = short.map(
      ({ host, label, name }) => ({
        awaits:
          host.length > 0 && nodes !== undefined && !nodes.includes(host)
            ? `node ${host} has not joined`
            : (AWAITS_OPERATOR[name] ?? ""),
        label,
        manual: host.length > 0 || name in AWAITS_OPERATOR,
      })
    );
    return { notReady, total: rows.length };
  });

const checkWorkloadsReady = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkWorkloadsReadyProgram() {
    rec.line("== workloads ready ==");
    const workloads = yield* listWorkloads(repoRoot);
    if (workloads === undefined) {
      rec.bad("cannot list workloads");
      return;
    }
    const { notReady, total } = workloads;
    for (const { awaits, label } of notReady) {
      if (awaits.length > 0) {
        rec.warn(`${label} not ready: ${awaits}; fails the manual phase`);
      } else {
        rec.bad(`${label} not ready`);
      }
    }
    if (notReady.length === 0) {
      rec.ok(`every Deployment and StatefulSet is ready (${total})`);
    }
  });

const checkDeferredWorkloads = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkDeferredWorkloadsProgram() {
    rec.line("== workloads waiting on a human step ==");
    const workloads = yield* listWorkloads(repoRoot);
    if (workloads === undefined) {
      rec.bad("cannot list workloads");
      return;
    }
    const deferred = workloads.notReady.filter(({ manual }) => manual);
    for (const { awaits, label } of deferred) {
      rec.bad(`${label} not ready${awaits.length > 0 ? `: ${awaits}` : ""}`);
    }
    if (deferred.length === 0) {
      rec.ok("none");
    }
  });

const checkImageAdmissionAndEso = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkImageAdmissionAndEsoProgram() {
    rec.line("== image admission (policy-controller) ==");
    const availRes = yield* runKubectl(
      [
        "-n",
        "cosign-system",
        "get",
        "deploy",
        "policy-controller-webhook",
        "-o",
        'jsonpath={.status.conditions[?(@.type=="Available")].status}',
      ],
      repoRoot
    );
    const avail = availRes.exitCode === 0 ? availRes.stdout.trim() : "";
    if (avail === "True") {
      rec.ok("policy-controller-webhook Available");
    } else {
      rec.bad(
        `policy-controller-webhook not Available (${avail || "missing"}); docs/rebuild-runbook.md 3.4`
      );
    }

    rec.line("== secret sync (ESO) ==");
    const stores = yield* runKubectl(
      [
        "get",
        "clustersecretstores,secretstores",
        "-A",
        "-o",
        'jsonpath={range .items[*]}{.kind}/{.metadata.namespace}/{.metadata.name} {.status.conditions[?(@.type=="Ready")].status}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (stores.exitCode !== 0) {
      rec.bad("cannot list secret stores");
    } else if (stores.stdout.trim().length === 0) {
      rec.bad("no secret store exists");
    }
    const ess = yield* runKubectl(
      [
        "get",
        "externalsecrets",
        "-A",
        "-o",
        'jsonpath={range .items[*]}{.kind}/{.metadata.namespace}/{.metadata.name} {.status.conditions[?(@.type=="Ready")].status}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (ess.exitCode !== 0) {
      rec.bad("cannot list ExternalSecrets");
    }
    for (const raw of `${stores.stdout}\n${ess.stdout}`.split(/\r?\n/u)) {
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const [obj = "", state = ""] = trimmed.split(/\s+/u);
      if (state === "True") {
        rec.ok(`${obj} Ready`);
      } else if (obj === OPTIONAL_EXTERNAL_SECRET) {
        rec.warn(`${obj} not Ready: optional (docs/secrets-inventory.md)`);
      } else {
        rec.bad(`${obj} not Ready (${state || "no status"})`);
      }
    }
  });

const checkPostgresAndDeployer = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkPostgresAndDeployerProgram() {
    rec.line("== postgres (CNPG) ==");
    const pgRes = yield* runKubectl(
      [
        "-n",
        "database",
        "get",
        "cluster",
        "pg-primary",
        "-o",
        "jsonpath={.status.phase}|{.status.readyInstances}|{.spec.instances}",
      ],
      repoRoot
    );
    const pg = pgRes.exitCode === 0 ? pgRes.stdout.trim() : "";
    if (pg.startsWith("Cluster in healthy state|")) {
      const [, readyRaw = "0", want = ""] = pg.split("|");
      const ready = readyRaw.length > 0 ? readyRaw : "0";
      if (ready === want) {
        rec.ok(`pg-primary healthy, ${ready}/${want} ready`);
      } else {
        rec.bad(`pg-primary ${ready}/${want} instances ready`);
      }
    } else {
      rec.bad(
        `pg-primary not healthy (${pg || "missing"}): kubectl -n database get cluster pg-primary`
      );
    }

    rec.line("== deployer ==");
    const lastRes = yield* runKubectl(
      [
        "-n",
        "agents",
        "get",
        "cronjob",
        "deployer",
        "-o",
        "jsonpath={.status.lastSuccessfulTime}",
      ],
      repoRoot
    );
    const last = lastRes.exitCode === 0 ? lastRes.stdout.trim() : "";
    if (last.length === 0) {
      rec.bad("deployer has never succeeded");
    } else {
      const nowMs = yield* Clock.currentTimeMillis;
      const lastMs = Date.parse(last);
      const age = Number.isNaN(lastMs)
        ? Number.POSITIVE_INFINITY
        : Math.floor((nowMs - lastMs) / 1000);
      if (age <= DEPLOYER_MAX_AGE_SECS) {
        rec.ok(`deployer last succeeded ${age}s ago`);
      } else {
        rec.bad(
          `deployer last succeeded ${age}s ago (limit ${DEPLOYER_MAX_AGE_SECS}s): {job_name=~"deployer-.*"} in Loki`
        );
      }
    }
  });

const checkWorkloadsAndOperators = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkWorkloadsAndOperatorsProgram() {
    yield* checkWorkloadsReady(rec, repoRoot);
    yield* checkImageAdmissionAndEso(rec, repoRoot);
    yield* checkPostgresAndDeployer(rec, repoRoot);
  });

const checkTailscaleHttpsTargets = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkTailscaleHttpsTargetsProgram() {
    const http = yield* HttpProbe;
    for (const target of HTTPS_TARGETS) {
      const hostRes = yield* runKubectl(
        [
          "get",
          "ingress",
          target.ingress,
          "-n",
          target.namespace,
          "-o",
          "jsonpath={.status.loadBalancer.ingress[0].hostname}",
        ],
        repoRoot
      );
      const host = hostRes.exitCode === 0 ? hostRes.stdout.trim() : "";
      if (host.length === 0) {
        if (target.required) {
          rec.bad(
            `ingress ${target.namespace}/${target.ingress} has no tailnet hostname yet`
          );
        } else {
          rec.warn(
            `ingress ${target.namespace}/${target.ingress} has no tailnet hostname (not deployed?)`
          );
        }
        continue;
      }
      const url = `https://${host}${target.path}`;
      const probe = yield* http.probeStatus(url, 10_000);
      if (!probe.ok) {
        rec.bad(
          `${url} request failed (${probe.error ?? "connection error"}; code ${probe.status})`
        );
      } else if (probe.status === 200) {
        rec.ok(`${url} -> 200`);
      } else {
        rec.bad(
          `${url} -> ${probe.status} (proxy logs: kubectl logs -n tailscale -l tailscale.com/parent-resource=${target.ingress})`
        );
      }
    }
  });

const checkTailscaleExposure = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkTailscaleExposureProgram() {
    rec.line("== tailscale exposure ==");
    yield* checkTailscaleHttpsTargets(rec, repoRoot);

    const svcs = yield* runKubectl(
      [
        "get",
        "svc",
        "-A",
        "-o",
        'jsonpath={range .items[?(@.spec.loadBalancerClass=="tailscale")]}{.metadata.namespace} {.metadata.name} {.metadata.annotations.tailscale\\.com/hostname} {.metadata.annotations.tailscale\\.com/tags}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (svcs.exitCode === 0) {
      for (const raw of svcs.stdout.split(/\r?\n/u)) {
        const parts = raw.trim().split(/\s+/u).filter(Boolean);
        if (parts.length < 2) {
          continue;
        }
        const [ns = "", name = "", host = "", tags = ""] = parts;
        if (host.length > 0 && tags === "tag:k8s-operator") {
          rec.ok(`svc ${ns}/${name} (${host}, ${tags})`);
        } else {
          rec.bad(
            `svc ${ns}/${name} missing tailscale.com/hostname or tags=tag:k8s-operator (host='${host}' tags='${tags}')`
          );
        }
      }
    } else {
      rec.bad("cannot list Services");
    }

    const ings = yield* runKubectl(
      [
        "get",
        "ingress",
        "-A",
        "-o",
        'jsonpath={range .items[?(@.spec.ingressClassName=="tailscale")]}{.metadata.namespace} {.metadata.name} {.metadata.annotations.tailscale\\.com/tags}{"\\n"}{end}',
      ],
      repoRoot
    );
    if (ings.exitCode === 0) {
      for (const raw of ings.stdout.split(/\r?\n/u)) {
        const parts = raw.trim().split(/\s+/u).filter(Boolean);
        if (parts.length < 2) {
          continue;
        }
        const [ns = "", name = "", tags = ""] = parts;
        if (tags === "tag:k8s-operator") {
          rec.ok(`ingress ${ns}/${name} (${tags})`);
        } else {
          rec.bad(
            `ingress ${ns}/${name} missing tailscale.com/tags=tag:k8s-operator (got '${tags}')`
          );
        }
      }
    } else {
      rec.bad("cannot list Ingresses");
    }

    const ptagsRes = yield* runKubectl(
      [
        "get",
        "deploy",
        "operator",
        "-n",
        "tailscale",
        "-o",
        'jsonpath={.spec.template.spec.containers[*].env[?(@.name=="PROXY_TAGS")].value}',
      ],
      repoRoot
    );
    const ptags = ptagsRes.exitCode === 0 ? ptagsRes.stdout.trim() : "";
    if (ptags === "tag:k8s-operator") {
      rec.ok("operator PROXY_TAGS=tag:k8s-operator");
    } else {
      rec.bad(
        `operator PROXY_TAGS='${ptags}' (reinstall with -f deploy/tailscale/values.yaml)`
      );
    }
  });

const checkManual = (rec: CheckRecorder, repoRoot: string) =>
  Effect.gen(function* checkManualProgram() {
    rec.line("== hermes gateway (after hermes setup --portal) ==");
    const gwRes = yield* runKubectl(
      [
        "exec",
        "-n",
        "agents",
        "hermes-0",
        "--",
        "sh",
        "-c",
        'ps aux | grep -c "[g]ateway run"',
      ],
      repoRoot
    );
    const count = gwRes.exitCode === 0 ? Number(gwRes.stdout.trim()) : 0;
    if (Number.isFinite(count) && count >= 1) {
      rec.ok("gateway running");
    } else {
      rec.bad(
        "gateway not running: run the hermes step in docs/rebuild-runbook.md 3.10"
      );
    }
  });

export const runRebuildCheck = (
  phase: RebuildPhase,
  repoRoot: string,
  scope: RebuildScope = "full"
): Effect.Effect<CliOutcome, HostOpsError, Process | HttpProbe | FileSystem> =>
  Effect.gen(function* runRebuildCheckProgram() {
    const kubeconfig = yield* Config.String("KUBECONFIG").pipe(
      Config.withDefault("<default>"),
      Effect.orElseSucceed(() => "<default>")
    );
    const ready = yield* runKubectl(
      ["get", "--raw=/readyz", "--request-timeout=10s"],
      repoRoot,
      15_000
    );
    if (ready.exitCode !== 0) {
      return yield* hostOpsError(
        "preflight",
        `FAIL: API server unreachable (KUBECONFIG=${kubeconfig})`
      );
    }

    const rec = makeRecorder();
    if (phase === "nodes") {
      yield* checkNodes(rec, repoRoot);
    }
    if (phase === "cluster" || phase === "all") {
      yield* checkNodes(rec, repoRoot);
      const home = yield* runKubectl(["kustomize", "clusters/home"], repoRoot);
      const homeYaml = home.exitCode === 0 ? home.stdout : "";
      yield* checkNodeIp(rec, repoRoot, homeYaml);
      yield* checkManifestConformance(rec, repoRoot);
      const nasRender =
        scope === "full"
          ? yield* checkNasBackupDrift(rec, repoRoot)
          : undefined;
      if (scope === "core") {
        rec.warn(
          "NAS backup and restore evidence not observed in core rebuild; see docs/runbook-nas-backup-recovery.md"
        );
      }
      const desired = yield* renderDesired(
        repoRoot,
        homeYaml,
        home.exitCode === 0,
        nasRender
      );
      yield* checkOrphans(rec, repoRoot, desired);
      yield* checkRoutes(rec, repoRoot, desired);
      yield* checkWorkloadsAndOperators(rec, repoRoot);
      yield* checkTailscaleExposure(rec, repoRoot);
    }
    if (phase === "manual" || phase === "all") {
      yield* checkManual(rec, repoRoot);
      yield* checkDeferredWorkloads(rec, repoRoot);
    }

    rec.line("");
    if (rec.failCount() === 0) {
      rec.line(`ALL CHECKS PASS (${phase})`);
      return { exitCode: 0, stderr: [], stdout: rec.lines() };
    }
    rec.line(`CHECKS FAILED (${phase})`);
    return { exitCode: 1, stderr: [], stdout: rec.lines() };
  });
