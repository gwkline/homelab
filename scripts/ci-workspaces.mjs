import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

const repoUrl = (path) => new URL(`../${path}`, import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(repoUrl(path), "utf-8"));
const readOptionalJson = (path) =>
  existsSync(repoUrl(path)) ? readJson(path) : null;

const workspaces = readJson("tsconfig.check.json").references.map(
  ({ path }) => path
);
const consoleWorkspace = "apps/console";
const shared = [
  ".github/workflows/ci.yaml",
  ".npmrc",
  "package.json",
  "package-lock.json",
  "scripts/ci-gates.mjs",
  "scripts/ci-workspaces.mjs",
  "tsconfig.base.json",
];
// Workspaces that import a package without listing it in a package.json
// (no manifest or test-only import).
const extraWorkspaceDeps = [
  [consoleWorkspace, ["packages/fixtures"]],
  ["deploy/deployer", ["packages/process"]],
  ["scripts/ci", ["packages/process"]],
  ["tools/t3code", ["packages/process"]],
];

const addEdge = (graph, from, to) => {
  let targets = graph.get(from);
  if (!targets) {
    targets = new Set();
    graph.set(from, targets);
  }
  targets.add(to);
};

const collectTransitive = (seeds, graph) => {
  const visited = new Set(seeds);
  for (const current of visited) {
    for (const next of graph.get(current) ?? []) {
      visited.add(next);
    }
  }
  return visited;
};

const buildDependencyGraphs = () => {
  const workspaceByPackage = new Map();
  const manifests = new Map();
  for (const workspace of workspaces) {
    const manifest = readOptionalJson(`${workspace}/package.json`);
    if (!manifest) {
      continue;
    }
    manifests.set(workspace, manifest);
    if (manifest.name) {
      workspaceByPackage.set(manifest.name, workspace);
    }
  }

  const resolvePackage = (name) => {
    if (workspaceByPackage.has(name)) {
      return workspaceByPackage.get(name);
    }
    if (name.startsWith("@homelab/")) {
      const candidate = `packages/${name.slice("@homelab/".length)}`;
      if (existsSync(repoUrl(candidate))) {
        return candidate;
      }
    }
    return null;
  };

  const manifestDependencies = new Map();
  const reverseDependents = new Map();
  const packageNodes = new Set(
    workspaces.filter((workspace) => workspace.startsWith("packages/"))
  );

  for (const [workspace, manifest] of manifests) {
    const depNames = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
      ...Object.keys(manifest.optionalDependencies ?? {}),
    ];
    for (const depName of depNames) {
      const target = resolvePackage(depName);
      if (!target || target === workspace) {
        continue;
      }
      addEdge(manifestDependencies, workspace, target);
      addEdge(reverseDependents, target, workspace);
      if (target.startsWith("packages/")) {
        packageNodes.add(target);
      }
    }
  }

  for (const [workspace, deps] of extraWorkspaceDeps) {
    for (const dep of deps) {
      addEdge(reverseDependents, dep, workspace);
      if (dep.startsWith("packages/")) {
        packageNodes.add(dep);
      }
    }
  }

  return {
    knownPackages: [...packageNodes],
    manifestDependencies,
    reverseDependents,
  };
};

const { knownPackages, manifestDependencies, reverseDependents } =
  buildDependencyGraphs();

const withPackageDeps = (roots) => [
  ...new Set([
    ...roots,
    ...collectTransitive(
      roots.filter((root) => knownPackages.includes(root)),
      manifestDependencies
    ),
  ]),
];

const consoleInputs = [
  ...collectTransitive([consoleWorkspace], manifestDependencies),
  "deploy/console",
  "packages/fixtures",
  "packages/github",
];
const fullWorkspaceInputs = [
  "scripts/ci/vitest-sequencer.ts",
  "tsconfig.check.json",
  "vitest.config.ts",
];
const knowledgePostgresInputs = [
  "apps/knowledge",
  "packages/domain",
  "packages/pg",
  "packages/process",
  "package.json",
  "package-lock.json",
  ".npmrc",
  ".github/workflows/ci.yaml",
  "scripts/ci-gates.mjs",
];
const fixtureTools = ["scripts/install-ci-tools.sh"];
const renderInputs = ["clusters/home", "deploy/components", "deploy/console"];
// The bases clusters/home renders, which Photos and TypeScript fixtures assert
// on. ci-gates.mjs keeps this list equal to the kustomization.
export const homeRenderBases = [
  "cloudbeaver",
  "console",
  "deployer",
  "email-classifier",
  "factory",
  "github-tokens",
  "grafana",
  "headlamp",
  "hermes",
  "image-policy",
  "loki",
  "namespaces",
  "panel-storage",
  "policies",
  "postgres",
  "retained-secrets",
  "t3code",
  "t3code-desktop",
  "tailscale",
  "victoriametrics",
  "work-docker-vm",
  "work-t3code",
  "work-t3code-desktop",
].map((app) => `deploy/${app}/base`);
const fixtureInputs = {
  deployer: withPackageDeps([
    "deploy/deployer",
    "packages/process",
    "scripts/ci/verify-checks.ts",
    "scripts/ci/verify.ts",
    "scripts/verify.sh",
  ]),
  photos: withPackageDeps([
    ...fixtureTools,
    ...renderInputs,
    "apps/photos",
    "deploy/photos",
    "packages/process",
    "vitest.config.ts",
  ]),
  // The smoke test runs containers and renders nothing.
  photosRuntime: ["apps/photos", "deploy/photos"],
  shellFixtures: withPackageDeps([
    ...fixtureTools,
    "apps/factory/lib",
    "apps/factory/medic",
    "apps/factory/orchestrator",
    "apps/factory/reviewer",
    "apps/factory/worker",
    "apps/photos",
    "apps/shared",
    "apps/t3code",
    "deploy/factory",
    "packages/process",
    "scripts/ci/run-shell-fixtures.ts",
    "scripts/run-shell-fixtures.sh",
    "tools/build-shims",
    "tools/resource-guard",
    "tools/skills",
    "tools/t3code",
  ]),
  typescriptFixtures: withPackageDeps([
    ...fixtureTools,
    ...renderInputs,
    "apps/factory/lib",
    "apps/factory/orchestrator",
    "apps/factory/worker",
    "apps/shared",
    "deploy/deployer",
    "deploy/eso",
    "deploy/github-tokens",
    "deploy/image-policy",
    "deploy/knowledge",
    "deploy/panel-storage",
    "deploy/policies",
    "deploy/t3code-desktop",
    "deploy/tailscale",
    "deploy/work-docker-vm",
    "deploy/work-t3code",
    "deploy/work-t3code-desktop",
    "packages/domain",
    "packages/github",
    "packages/process",
    "scripts/tailnet.jq",
    "tools/ghcr-retention",
    "tools/new-job",
    "tools/postgres-ops",
    "tools/t3code",
    "tools/workspace",
    "vitest.config.ts",
  ]),
};
const shellFixturePath =
  /^(?:apps\/(?:factory\/)?|deploy\/)[^/]+\/tests\/[^/]+\.test\.sh$/u;
const consumers = [
  ["apps/factory/github-app/token-service.ts", ["apps/factory/collector"]],
  [
    "apps/factory/lib",
    [
      "apps/factory/collector",
      "apps/factory/orchestrator",
      "apps/factory/reviewer",
      "packages/domain",
    ],
  ],
  ["apps/factory/orchestrator", ["packages/domain"]],
  ["deploy/console", [consoleWorkspace, "packages/k8s"]],
  ["deploy/factory/base", ["apps/factory/orchestrator"]],
  ["tools/workspace", ["apps/hermes"]],
];

const within = (path, prefix) =>
  path === prefix || path.startsWith(`${prefix}/`);

const touches = (paths, roots) =>
  paths.some((path) => roots.some((root) => within(path, root)));

const isUnknownPackagePath = (path) =>
  within(path, "packages") && !knownPackages.some((pkg) => within(path, pkg));

const selectWorkspaces = (paths) => {
  const directlyChanged = new Set();
  const selected = new Set();
  for (const path of paths) {
    for (const node of [...workspaces, ...knownPackages]) {
      if (within(path, node)) {
        directlyChanged.add(node);
      }
    }
    for (const [input, dependents] of consumers) {
      if (within(path, input)) {
        for (const workspace of dependents) {
          selected.add(workspace);
        }
      }
    }
  }
  for (const workspace of collectTransitive(
    directlyChanged,
    reverseDependents
  )) {
    selected.add(workspace);
  }
  return workspaces.filter((workspace) => selected.has(workspace));
};

export const scopeForPaths = (paths) => {
  const all = paths === null || touches(paths, shared);
  const unknownPackage = !all && paths.some(isUnknownPackagePath);
  const homeRenderBase = all || touches(paths, homeRenderBases);
  const scope = {
    console: all || touches(paths, consoleInputs),
    deployer: all || touches(paths, fixtureInputs.deployer),
    knowledgePostgres: all || touches(paths, knowledgePostgresInputs),
    photos:
      homeRenderBase || unknownPackage || touches(paths, fixtureInputs.photos),
    photosRuntime: all || touches(paths, fixtureInputs.photosRuntime),
    shellFixtures:
      all ||
      touches(paths, fixtureInputs.shellFixtures) ||
      paths.some((path) => shellFixturePath.test(path)),
    typescriptFixtures:
      homeRenderBase ||
      unknownPackage ||
      touches(paths, fixtureInputs.typescriptFixtures),
  };
  if (all || unknownPackage || touches(paths, fullWorkspaceInputs)) {
    return { ...scope, workspaces: "all" };
  }
  return {
    ...scope,
    workspaces: selectWorkspaces(paths),
  };
};

const commitShaPattern = /^[a-f0-9]{40}$/u;

const runCommand = (command, args) =>
  spawnSync(command, args, { encoding: "utf-8" });

const mainRunEvents = new Set(["push", "schedule", "workflow_dispatch"]);

export const resolveBaseCommit = (env = process.env, exec = runCommand) => {
  const event = env.GITHUB_EVENT_NAME;
  if (event === "pull_request") {
    const base = env.PR_BASE ?? "";
    return commitShaPattern.test(base) ? base : null;
  }
  if (event !== "push" || env.GITHUB_REF !== "refs/heads/main") {
    return null;
  }
  const runs = exec("gh", [
    "run",
    "list",
    "--workflow",
    "ci.yaml",
    "--branch",
    "main",
    "--status",
    "success",
    "--limit",
    "10",
    "--json",
    "headSha,event",
  ]);
  if (runs.status !== 0) {
    console.warn(
      "Last green main CI run lookup failed; running full workspace checks"
    );
    return null;
  }
  let base = "";
  try {
    const list = JSON.parse(runs.stdout || "[]");
    base = list.find((run) => mainRunEvents.has(run?.event))?.headSha ?? "";
  } catch {
    console.warn(
      "Last green main CI run output was invalid; running full workspace checks"
    );
    return null;
  }
  if (!commitShaPattern.test(base)) {
    console.warn(
      "No prior green main CI run found; running full workspace checks"
    );
    return null;
  }
  const head = exec("git", ["rev-parse", "HEAD"]);
  if (head.status !== 0 || head.stdout.trim() === base) {
    console.warn(
      "HEAD matches last green main CI run; running full workspace checks"
    );
    return null;
  }
  const ancestor = exec("git", ["merge-base", "--is-ancestor", base, "HEAD"]);
  if (ancestor.status !== 0) {
    console.warn(
      "Last green main commit is not an ancestor of HEAD; running full workspace checks"
    );
    return null;
  }
  return base;
};

const changedPaths = (base) => {
  if (!base) {
    return null;
  }
  const diff = runCommand("git", [
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    "HEAD",
    "--",
  ]);
  if (diff.status !== 0) {
    console.warn("Base diff unavailable; running full workspace checks");
    return null;
  }
  const paths = diff.stdout.split("\0").filter(Boolean);
  console.log(
    `Scoped against ${base.slice(0, 12)} (${paths.length} changed file(s))`
  );
  return paths;
};

const npm = (...args) => {
  const result = spawnSync("npm", args, { stdio: "inherit" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

const runNativePrelude = async () => {
  const commands = [
    ["run", "test:ci-scripts"],
    ["test", "-w", "apps/knowledge"],
    ["test", "-w", "apps/knowledge-embedder"],
    ["test", "-w", "apps/factory/collector"],
    ["test", "-w", "apps/factory/github-app"],
    ["run", "test:knowledge-context", "-w", "apps/factory/orchestrator"],
  ];
  const results = await Promise.all(
    commands.map((args) => {
      const { promise, resolve } = Promise.withResolvers();
      const child = spawn("npm", args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = [];
      let error;
      child.stdout.setEncoding("utf-8").on("data", (chunk) => {
        output.push(chunk);
      });
      child.stderr.setEncoding("utf-8").on("data", (chunk) => {
        output.push(chunk);
      });
      child.once("error", (cause) => {
        error = cause;
      });
      child.once("close", (code, signal) => {
        resolve({ code, error, output: output.join(""), signal });
      });
      return promise;
    })
  );

  let status = 0;
  const log = [];
  for (const [index, args] of commands.entries()) {
    const { code, error, output, signal } = results[index];
    log.push(`\n> npm ${args.join(" ")}\n`, output);
    if (error || signal) {
      log.push(`${error ?? `npm terminated by ${signal}`}\n`);
    }
    status ||= error || signal ? 1 : (code ?? 1);
  }
  const flushed = Promise.withResolvers();
  process.stdout.write(log.join(""), flushed.resolve);
  await flushed.promise;
  return status;
};

const runFullTests = async () => {
  const shard = process.env.CI_VITEST_SHARD;
  if (!shard) {
    return npm("test");
  }
  if (shard !== "1/2" && shard !== "2/2") {
    throw new Error("Invalid CI_VITEST_SHARD");
  }
  if (shard === "1/2") {
    const status = await runNativePrelude();
    if (status !== 0) {
      process.exitCode = status;
      return;
    }
  }
  return npm("exec", "--", "vitest", "run", `--shard=${shard}`);
};

const runScoped = (operation) => {
  // Many tests start Node subprocesses that compile the same modules.
  process.env.NODE_COMPILE_CACHE ||= nodePath.join(
    tmpdir(),
    "node-compile-cache"
  );
  const raw = process.env.CI_WORKSPACES || "all";
  if (raw === "all") {
    return operation === "test" ? runFullTests() : npm("run", "typecheck");
  }
  const selected = JSON.parse(raw);
  if (
    !Array.isArray(selected) ||
    !selected.every((workspace) => workspaces.includes(workspace))
  ) {
    throw new Error("Invalid CI_WORKSPACES");
  }
  if (!selected.length) {
    return;
  }
  if (operation === "typecheck") {
    return npm(
      "exec",
      "--",
      "effect-tsgo",
      "tsc",
      "-b",
      "--incremental",
      ...selected
    );
  }
  const projects = [];
  const native = [];
  for (const workspace of selected) {
    if (workspace === "deploy/deployer") {
      // Its Node tests already run in validate via scripts/verify.sh.
      continue;
    }
    if (workspace === "scripts/ci") {
      npm("run", "test:ci-scripts");
      continue;
    }
    if (workspace === "apps/factory/orchestrator") {
      npm("run", "test:knowledge-context", "-w", workspace);
    }
    const manifest = readJson(`${workspace}/package.json`);
    if (manifest.scripts.test === "vitest run") {
      projects.push("--project", manifest.name);
    } else {
      native.push("--workspace", workspace);
    }
  }
  if (native.length) {
    npm("test", ...native);
  }
  if (projects.length) {
    npm("exec", "--", "vitest", "run", ...projects);
  }
};

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.filename === nodePath.resolve(process.argv[1]);

if (isMain) {
  const [operation] = process.argv.slice(2);
  if (operation === "scope") {
    const base = resolveBaseCommit();
    const scope = scopeForPaths(changedPaths(base));
    const selection =
      typeof scope.workspaces === "string"
        ? scope.workspaces
        : JSON.stringify(scope.workspaces);
    console.log(
      `Workspace checks: ${selection}; Console browser and build: ${scope.console}`
    );
    const output = [
      `base=${base ?? ""}`,
      `workspaces=${selection}`,
      `console=${scope.console}`,
      `knowledge_postgres=${scope.knowledgePostgres}`,
      `photos=${scope.photos}`,
      `photos_runtime=${scope.photosRuntime}`,
      `typescript_fixtures=${scope.typescriptFixtures}`,
      `shell_fixtures=${scope.shellFixtures}`,
      `unit_tests_shard_2=${scope.workspaces === "all"}`,
      `deployer=${scope.deployer}`,
    ].join("\n");
    console.log(output);
    appendFileSync(process.env.GITHUB_OUTPUT, `${output}\n`);
  } else if (operation === "test" || operation === "typecheck") {
    await runScoped(operation);
  } else {
    throw new Error("Expected scope, test or typecheck");
  }
}
