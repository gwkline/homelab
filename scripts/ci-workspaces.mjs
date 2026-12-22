import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf-8"));

const workspaces = readJson("tsconfig.check.json").references.map(
  ({ path }) => path
);
const consoleWorkspace = "apps/console";
const shared = [
  ".github/workflows/ci.yaml",
  ".npmrc",
  "package.json",
  "package-lock.json",
  "scripts/ci-workspaces.mjs",
  "tsconfig.base.json",
];
const consoleInputs = [
  ...shared,
  consoleWorkspace,
  "deploy/console",
  "packages/api",
  "packages/design",
  "packages/domain",
  "packages/fixtures",
  "packages/github",
  "packages/k8s",
  "packages/telemetry",
  "packages/victoriametrics",
];
const fullWorkspaceInputs = [
  ...shared,
  "packages",
  "tsconfig.check.json",
  "vitest.config.ts",
];
const consumers = [
  ["apps/factory/github-app/token-service.ts", ["apps/factory/collector"]],
  ["apps/factory/lib", ["apps/factory/collector", "packages/domain"]],
  ["apps/factory/orchestrator", ["packages/domain"]],
  ["deploy/console", [consoleWorkspace, "packages/k8s"]],
];

const within = (path, prefix) =>
  path === prefix || path.startsWith(`${prefix}/`);

export const scopeForPaths = (paths) => {
  if (!paths) {
    return { console: true, workspaces: "all" };
  }
  const console = paths.some((path) =>
    consoleInputs.some((root) => within(path, root))
  );
  if (
    paths.some((path) => fullWorkspaceInputs.some((root) => within(path, root)))
  ) {
    return { console, workspaces: "all" };
  }
  const selected = new Set();
  for (const path of paths) {
    for (const workspace of workspaces) {
      if (within(path, workspace)) {
        selected.add(workspace);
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
  return {
    console,
    workspaces: workspaces.filter((workspace) => selected.has(workspace)),
  };
};

const changedPaths = () => {
  const base = process.env.PR_BASE ?? "";
  if (
    process.env.GITHUB_EVENT_NAME !== "pull_request" ||
    !/^[a-f0-9]{40}$/u.test(base)
  ) {
    return null;
  }
  const diff = spawnSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--"],
    { encoding: "utf-8" }
  );
  if (diff.status !== 0) {
    console.warn("PR base diff unavailable; running full workspace checks");
    return null;
  }
  return diff.stdout.split("\0").filter(Boolean);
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

const runScoped = (operation) => {
  const raw = process.env.CI_WORKSPACES || "all";
  if (raw === "all") {
    return operation === "test" ? npm("test") : npm("run", "typecheck");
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

if (import.meta.main) {
  const [operation] = process.argv.slice(2);
  if (operation === "scope") {
    const scope = scopeForPaths(changedPaths());
    const selection =
      typeof scope.workspaces === "string"
        ? scope.workspaces
        : JSON.stringify(scope.workspaces);
    console.log(
      `Workspace checks: ${selection}; Console browser and build: ${scope.console}`
    );
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `workspaces=${selection}\nconsole=${scope.console}\n`
    );
  } else if (operation === "test" || operation === "typecheck") {
    runScoped(operation);
  } else {
    throw new Error("Expected scope, test or typecheck");
  }
}
