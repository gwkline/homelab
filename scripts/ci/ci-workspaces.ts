import { tmpdir } from "node:os";
import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
  Predicate,
  Schema,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import YAML from "yaml";

import { isMain, runCommand, setExitCode } from "./gate-cli.ts";
import { changedLockWorkspaces } from "./image-scope.ts";
import type { Lock } from "./image-scope.ts";

const repoRoot = nodePath.join(import.meta.dirname, "../..");
const references = Schema.fromJsonString(
  Schema.Struct({
    references: Schema.Array(Schema.Struct({ path: Schema.String })),
  })
);
const dependencySet = Schema.optional(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
);
const workspaceManifest = Schema.fromJsonString(
  Schema.Struct({
    dependencies: dependencySet,
    devDependencies: dependencySet,
    name: Schema.optional(Schema.String),
    optionalDependencies: dependencySet,
    peerDependencies: dependencySet,
  })
);

const consoleWorkspace = "apps/console";
const shared = [
  ".github/workflows/ci.yaml",
  ".npmrc",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "scripts/ci/ci-workspaces.ts",
  "scripts/ci/gate-cli.ts",
  "scripts/ci/image-scope.ts",
  "scripts/ci/install-bun.sh",
  "tsconfig.base.json",
];
// Workspaces that import a package without listing it in a package.json
// (no manifest or test-only import).
const extraWorkspaceDeps: readonly (readonly [string, readonly string[]])[] = [
  [consoleWorkspace, ["packages/fixtures"]],
  ["deploy/deployer", ["packages/process", "tools/apps-iac"]],
  ["scripts/ci", ["packages/process"]],
  ["tools/t3code", ["packages/process"]],
];

type Graph = Map<string, Set<string>>;

const addEdge = (graph: Graph, from: string, to: string) => {
  let targets = graph.get(from);
  if (!targets) {
    targets = new Set();
    graph.set(from, targets);
  }
  targets.add(to);
};

const collectTransitive = (seeds: Iterable<string>, graph: Graph) => {
  const visited = new Set(seeds);
  for (const current of visited) {
    for (const next of graph.get(current) ?? []) {
      visited.add(next);
    }
  }
  return visited;
};

const buildDependencyGraphs = Effect.fnUntraced(function* buildDependencyGraphs(
  repo: string,
  workspaces: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const workspaceByPackage = new Map<string, string>();
  const manifests = new Map<string, typeof workspaceManifest.Type>();
  for (const workspace of workspaces) {
    const file = nodePath.join(repo, workspace, "package.json");
    if (!(yield* fs.exists(file))) {
      continue;
    }
    const manifest = yield* Schema.decodeEffect(workspaceManifest)(
      yield* fs.readFileString(file)
    );
    manifests.set(workspace, manifest);
    if (manifest.name) {
      workspaceByPackage.set(manifest.name, workspace);
    }
  }

  const resolvePackage = Effect.fnUntraced(function* resolvePackage(
    name: string
  ) {
    const known = workspaceByPackage.get(name);
    if (known !== undefined) {
      return known;
    }
    if (name.startsWith("@homelab/")) {
      const candidate = `packages/${name.slice("@homelab/".length)}`;
      if (yield* fs.exists(nodePath.join(repo, candidate))) {
        return candidate;
      }
    }
    return null;
  });

  const manifestDependencies: Graph = new Map();
  const reverseDependents: Graph = new Map();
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
      const target = yield* resolvePackage(depName);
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
});

const fullWorkspaceInputs = ["tsconfig.check.json", "vitest.config.ts"];
const knowledgePostgresInputs = [
  "apps/knowledge",
  "packages/domain",
  "packages/pg",
  "packages/process",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  ".npmrc",
  ".github/workflows/ci.yaml",
  "scripts/ci/install-bun.sh",
  "scripts/ci/knowledge-pg.ts",
];
const fixtureTools = ["tools/fetch-pinned"];
const renderInputs = ["clusters/home", "deploy/components", "deploy/console"];
// The bases clusters/home renders, which Photos and TypeScript fixtures assert
// on. The CI gate keeps this list equal to the kustomization.
export const homeRenderBases = [
  "cliproxyapi",
  "console",
  "coredns",
  "deployer",
  "email-classifier",
  "github-tokens",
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
  "work-ssd-headroom",
  "work-t3code",
  "work-t3code-desktop",
].map((app) => `deploy/${app}/base`);
const renderedManifests = ["clusters", "deploy"];
// What each suite in lanes.ts reads. A TypeScript fixture input that no suite
// lists runs them all.
export const fixtureSuiteInputs: Readonly<Record<string, readonly string[]>> = {
  "apps/shared": [
    "apps/shared",
    "tools/build-shims",
    "tools/host-ops",
    "tools/new-job",
    "tools/resource-guard",
  ],
  "deploy/image-policy": ["deploy/image-policy", "packages/process"],
  "deploy/policies": [
    ...renderedManifests,
    "packages/process",
    "tools/apps-iac",
    "tools/egress-smoke",
  ],
  "deploy/t3code-desktop/node-profiles": ["deploy/t3code-desktop"],
  "deploy/tailscale": [
    ...renderedManifests,
    "packages/process",
    "scripts/ci/verify-checks.ts",
  ],
  "deploy/work-t3code": ["deploy/work-t3code", "scripts/ci/manifest-schema.ts"],
  render: [
    "clusters",
    "deploy/components",
    "deploy/deployer",
    "deploy/eso",
    "deploy/github-tokens",
    "deploy/policies",
    "deploy/postgres",
    "deploy/t3code-desktop",
    "deploy/tsconfig.render-tests.json",
    "deploy/work-docker-vm",
    "deploy/work-t3code-desktop",
    "packages/process",
    "scripts/ci/manifest-schema.ts",
    "tools/apps-iac",
  ],
  "tools/apps-iac": [
    ...renderedManifests,
    "packages/process",
    "tools/apps-iac",
    "tools/bootstrap-iac",
  ],
  "tools/ghcr-retention": [
    "packages/github",
    "packages/process",
    "tools/ghcr-retention",
  ],
  "tools/new-job": ["packages/process", "tools/new-job"],
  "tools/postgres-ops": ["packages/process", "tools/postgres-ops"],
  "tools/skills": ["tools/skills"],
  "tools/t3code": ["packages/process", "tools/t3code", "tools/workspace"],
  "tools/workspace": ["packages/process", "tools/workspace"],
};
const allFixtureSuiteInputs = [
  ...fixtureTools,
  "scripts/ci/fixtures.vitest.config.ts",
  "scripts/ci/lanes.ts",
];
const shellFixturePath = /^(?:apps\/|deploy\/)[^/]+\/tests\/[^/]+\.test\.sh$/u;
const manifestDriftInputs = [
  "chat-model",
  "cliproxyapi",
  "coredns",
  "deployer",
  "email-classifier",
  "email-triage",
  "executor",
  "github-tokens",
  "image-policy",
  "kured",
  "loki",
  "namespaces",
  "nas-backup",
  "operator-policies",
  "panel-storage",
  "photos",
  "retained-secrets",
  "t3code",
  "t3code-desktop",
  "tailscale",
  "victoriametrics",
  "work-docker-vm",
  "work-ssd-headroom",
  "work-t3code",
  "work-t3code-desktop",
  "write-like-gavin",
].flatMap((base) => [`deploy/${base}/base`, `deploy/${base}/manifests.ts`]);
const consumers: readonly (readonly [string, readonly string[]])[] = [
  ["deploy/nas-backup/schedules.ts", ["apps/backup-alerts", "scripts/ci"]],
  [
    "deploy/victoriametrics/backup-schedules.ts",
    ["apps/backup-alerts", "scripts/ci"],
  ],
  ["deploy/console", [consoleWorkspace, "packages/k8s"]],
  ["deploy/longhorn", ["scripts/ci", "tools/host-ops"]],
  ["models/email-classifier/fetch", ["apps/email-triage"]],
  ["apps/knowledge/server", ["apps/write-like-gavin"]],
  ...manifestDriftInputs.map((input) => [input, ["scripts/ci"]] as const),
  ...["deploy/postgres/base", "deploy/postgres/manifests.ts"].map(
    (input) => [input, ["scripts/ci", "tools/apps-iac"]] as const
  ),
  ["renovate.json", ["tools/fetch-pinned"]],
  ["tools/workspace", ["apps/hermes"]],
];

const within = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

const touches = (paths: readonly string[], roots: readonly string[]) =>
  paths.some((path) => roots.some((root) => within(path, root)));

const verifyConfigFile =
  /(?:^|\/)(?:package\.json|bun\.lockb?|bunfig\.toml|\.npmrc|tsconfig[^/]*\.json|(?:vite|vitest)(?:\.[^/]+)?\.config\.[^/]+)$/u;
const verifySharedInputs = [
  ".github",
  "scripts/ci",
  "scripts/verify.sh",
  "tools/fetch-pinned",
];

interface WorkspaceScope {
  readonly console: boolean;
  readonly deployer: boolean;
  readonly knowledgePostgres: boolean;
  readonly photos: boolean;
  readonly photosRuntime: boolean;
  readonly renovate: boolean;
  readonly shellFixtures: boolean;
  readonly typescriptFixtures: boolean;
  readonly workspaces: readonly string[] | "all";
}

interface VerifyScope {
  readonly kustomize: boolean;
  readonly personalSkills: boolean;
}

export const loadWorkspaceScope = Effect.fnUntraced(
  function* loadWorkspaceScope(repo: string) {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* Schema.decodeEffect(references)(
      yield* fs.readFileString(nodePath.join(repo, "tsconfig.check.json"))
    );
    const workspaces = config.references.map(({ path }) => path);
    const personalSkillsWorkspace = "tools/personal-skills";
    const { knownPackages, manifestDependencies, reverseDependents } =
      yield* buildDependencyGraphs(repo, [
        ...workspaces,
        personalSkillsWorkspace,
      ]);

    const withPackageDeps = (roots: readonly string[]) => [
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
    const personalSkillsInputs = [
      "examples/personal-skills-fixture",
      ...collectTransitive([personalSkillsWorkspace], manifestDependencies),
    ];
    const kustomizeInputs = withPackageDeps([
      "clusters",
      "deploy",
      "packages/process",
    ]);
    const verifyScopeForPaths = (
      paths: readonly string[] | null,
      selection: WorkspaceScope["workspaces"]
    ): VerifyScope => {
      const all =
        paths === null ||
        selection === "all" ||
        touches(paths, verifySharedInputs) ||
        paths.some((path) => verifyConfigFile.test(path));
      return {
        kustomize: all || touches(paths, kustomizeInputs),
        personalSkills: all || touches(paths, personalSkillsInputs),
      };
    };
    const fixtureInputs = {
      deployer: withPackageDeps([
        "deploy/deployer",
        "packages/process",
        "tools/apps-iac",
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
        "scripts/ci/lanes.ts",
        "vitest.config.ts",
      ]),
      // The smoke test runs containers and renders nothing.
      photosRuntime: ["apps/photos", "deploy/photos"],
      shellFixtures: withPackageDeps([
        ...fixtureTools,
        "apps/shared/skills-lib.sh",
        "packages/process",
        "scripts/ci/lanes.ts",
        "scripts/ci/run-shell-fixtures.ts",
        "scripts/run-shell-fixtures.sh",
        "tools/skills",
      ]),
      typescriptFixtures: withPackageDeps([
        ...fixtureTools,
        ...renderInputs,
        "scripts/ci/fixtures.vitest.config.ts",
        "scripts/ci/lanes.ts",
        "scripts/ci/vitest-sequencer.ts",
        // A suite's selection is unreachable unless its inputs start the job.
        ...Object.values(fixtureSuiteInputs)
          .flat()
          .filter((input) => !renderedManifests.includes(input)),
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
        "deploy/tsconfig.render-tests.json",
        "deploy/work-docker-vm",
        "deploy/work-t3code",
        "deploy/work-t3code-desktop",
        "packages/domain",
        "packages/github",
        "packages/process",
        "scripts/ci/verify-checks.ts",
        "tools/apps-iac",
        "tools/build-shims",
        "tools/ghcr-retention",
        "tools/new-job",
        "tools/postgres-ops",
        "tools/resource-guard",
        "tools/skills",
        "tools/t3code",
        "tools/workspace",
        "vitest.config.ts",
      ]),
    };
    const isUnknownPackagePath = (path: string) =>
      within(path, "packages") &&
      !knownPackages.some((pkg) => within(path, pkg));

    const selectWorkspaces = (
      paths: readonly string[],
      knowledgePostgres: boolean
    ) => {
      const directlyChanged = new Set<string>();
      const selected = new Set<string>();
      if (knowledgePostgres) {
        selected.add("apps/knowledge");
      }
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

    const scopeForPaths = (paths: readonly string[] | null): WorkspaceScope => {
      const all = paths === null || touches(paths, shared);
      const unknownPackage = !all && paths.some(isUnknownPackagePath);
      const homeRenderBase = all || touches(paths, homeRenderBases);
      const scope = {
        console: all || touches(paths, consoleInputs),
        deployer: all || touches(paths, fixtureInputs.deployer),
        knowledgePostgres: all || touches(paths, knowledgePostgresInputs),
        photos:
          homeRenderBase ||
          unknownPackage ||
          touches(paths, fixtureInputs.photos),
        photosRuntime: all || touches(paths, fixtureInputs.photosRuntime),
        renovate: paths === null || paths.includes("renovate.json"),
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
        workspaces: selectWorkspaces(paths, scope.knowledgePostgres),
      };
    };

    const suiteRoots = Object.entries(fixtureSuiteInputs).map(
      ([suite, roots]) =>
        [suite, [...collectTransitive(roots, manifestDependencies)]] as const
    );
    const selectFixtureSuites = (paths: readonly string[] | null) => {
      if (
        paths === null ||
        touches(paths, shared) ||
        touches(paths, fullWorkspaceInputs) ||
        touches(paths, allFixtureSuiteInputs) ||
        paths.some(isUnknownPackagePath)
      ) {
        return "all";
      }
      const uncovered = paths.some(
        (path) =>
          touches([path], fixtureInputs.typescriptFixtures) &&
          !suiteRoots.some(([, roots]) => touches([path], roots))
      );
      const suites = suiteRoots
        .filter(([, roots]) => touches(paths, roots))
        .map(([suite]) => suite);
      return uncovered || suites.length === 0 ? "all" : suites.join(",");
    };

    return {
      scopeForPaths,
      selectFixtureSuites,
      verifyScopeForPaths,
      workspaces,
    };
  }
);

type Environment = Readonly<Record<string, string | undefined>>;
type Execute = (
  command: string,
  args: string[]
) => Effect.Effect<string, unknown, ChildProcessSpawner>;

const commitShaPattern = /^[a-f0-9]{40}$/u;
const mainRunEvents = new Set(["push", "schedule", "workflow_dispatch"]);
const runsSchema = Schema.fromJsonString(Schema.Array(Schema.Unknown));

const lookupLastGreenMainSha = Effect.fnUntraced(
  function* lookupLastGreenMainSha(exec: Execute) {
    const runs = yield* Effect.result(
      exec("gh", [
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
      ])
    );
    if (runs._tag === "Failure") {
      yield* Console.warn(
        "Last green main CI run lookup failed; running full workspace checks"
      );
      return null;
    }
    const list = yield* Effect.result(
      Schema.decodeEffect(runsSchema)(runs.success || "[]")
    );
    if (list._tag === "Failure") {
      yield* Console.warn(
        "Last green main CI run output was invalid; running full workspace checks"
      );
      return null;
    }
    const match = list.success.find(
      (run) =>
        Predicate.hasProperty(run, "event") &&
        typeof run.event === "string" &&
        mainRunEvents.has(run.event)
    );
    return Predicate.hasProperty(match, "headSha") ? match.headSha : undefined;
  }
);

export const resolveBaseCommit = Effect.fnUntraced(function* resolveBaseCommit(
  env: Environment,
  exec: Execute
) {
  const event = env.GITHUB_EVENT_NAME;
  if (event === "pull_request") {
    const base = env.PR_BASE ?? "";
    return commitShaPattern.test(base) ? base : null;
  }
  if (event !== "push" || env.GITHUB_REF !== "refs/heads/main") {
    return null;
  }
  const prefetched = env.CI_PREFETCHED_LAST_GREEN_SHA;
  const base =
    prefetched === undefined ? yield* lookupLastGreenMainSha(exec) : prefetched;
  if (base === null) {
    return null;
  }
  if (typeof base !== "string" || !commitShaPattern.test(base)) {
    yield* Console.warn(
      "No prior green main CI run found; running full workspace checks"
    );
    return null;
  }
  const head = yield* Effect.result(exec("git", ["rev-parse", "HEAD"]));
  if (head._tag === "Failure" || head.success.trim() === base) {
    yield* Console.warn(
      "HEAD matches last green main CI run; running full workspace checks"
    );
    return null;
  }
  const ancestor = yield* Effect.result(
    exec("git", ["merge-base", "--is-ancestor", base, "HEAD"])
  );
  if (ancestor._tag === "Failure") {
    yield* Console.warn(
      "Last green main commit is not an ancestor of HEAD; running full workspace checks"
    );
    return null;
  }
  return base;
});

const changedPaths = Effect.fnUntraced(function* changedPaths(
  base: string | null,
  exec: Execute
) {
  if (!base) {
    return null;
  }
  const diff = yield* Effect.result(
    exec("git", [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "HEAD",
      "--",
    ])
  );
  if (diff._tag === "Failure") {
    yield* Console.warn("Base diff unavailable; running full workspace checks");
    return null;
  }
  const paths = diff.success.split("\0").filter(Boolean);
  yield* Console.log(
    `Scoped against ${base.slice(0, 12)} (${paths.length} changed file(s))`
  );
  return paths;
});

class WorkspaceGateFailure extends Data.TaggedError("WorkspaceGateFailure")<{
  readonly message: string;
}> {}

const typecheckConfig = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      references: Schema.Array(Schema.Struct({ path: Schema.String })),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)]
  )
);
const testable = Schema.fromJsonString(
  Schema.Struct({ scripts: Schema.Struct({ test: Schema.NonEmptyString }) })
);
const decodeTestable = Schema.decodeOption(testable);
const projectLine = /^\s*"(?<project>[^"]+)",$/u;

// Which of the new workspaces tsconfig.check.json registers, or none if it
// changes in any other way.
const registeredWorkspaces = Effect.fnUntraced(function* registeredWorkspaces(
  before: string,
  after: string,
  added: ReadonlySet<string>
) {
  const decode = Schema.decodeEffect(typecheckConfig);
  const old = yield* decode(before);
  const next = yield* decode(after);
  const registered = next.references.filter(({ path }) => added.has(path));
  const rest = next.references.filter(({ path }) => !added.has(path));
  return isDeepStrictEqual({ ...next, references: rest }, old)
    ? new Set(registered.map(({ path }) => path))
    : new Set<string>();
});

const onlyAddsProjects = (
  before: string,
  after: string,
  projects: ReadonlySet<string>
) =>
  after
    .split("\n")
    .filter(
      (line) => !projects.has(line.match(projectLine)?.groups?.project ?? "")
    )
    .join("\n") === before;

// A lockfile change confined to workspace records concerns only those
// workspaces, and so does registering a new one for typecheck and tests.
// Anything else keeps the shared paths, which run everything.
const attributeSharedPaths = Effect.fnUntraced(function* attributeSharedPaths(
  base: string,
  paths: readonly string[],
  exec: Execute
) {
  if (!paths.includes("bun.lock")) {
    return paths;
  }
  const versions = (path: string) =>
    Effect.all([
      exec("git", ["show", `${base}:${path}`]),
      exec("git", ["show", `HEAD:${path}`]),
    ]);
  const [before, after] = yield* versions("bun.lock");
  // bun.lock is JSON with trailing commas, which the YAML parser accepts.
  const lock = yield* Effect.try({
    catch: () =>
      new WorkspaceGateFailure({ message: "bun.lock could not be parsed" }),
    try: () => ({
      after: YAML.parse(after) as Lock,
      before: YAML.parse(before) as Lock,
    }),
  });
  const changed = changedLockWorkspaces(lock.before, lock.after);
  if (!changed?.length) {
    return paths;
  }
  const added = new Set(
    changed.filter((path) => !Object.hasOwn(lock.before.workspaces ?? {}, path))
  );
  const manifests = yield* Effect.all(
    [...added].map((path) => exec("git", ["show", `HEAD:${path}/package.json`]))
  );
  // A scoped run calls each selected workspace's test script.
  if (manifests.some((text) => Option.isNone(decodeTestable(text)))) {
    return paths;
  }
  const attributed = new Set(["bun.lock"]);
  if (added.size > 0 && paths.includes("tsconfig.check.json")) {
    const registered = yield* registeredWorkspaces(
      ...(yield* versions("tsconfig.check.json")),
      added
    );
    if (registered.size > 0) {
      attributed.add("tsconfig.check.json");
      if (
        paths.includes("vitest.config.ts") &&
        onlyAddsProjects(...(yield* versions("vitest.config.ts")), registered)
      ) {
        attributed.add("vitest.config.ts");
      }
    }
  }
  return [
    ...paths.filter((path) => !attributed.has(path)),
    ...changed.map((workspace) => `${workspace}/package.json`),
  ];
});

const sharedE2eInputs = [
  ".github/workflows/e2e.yaml",
  "scripts/ci/ci-workspaces.ts",
  "scripts/ci/gate-cli.ts",
  "scripts/ci/install-bun.sh",
];
const consoleE2eInputs = [
  "apps/console",
  "packages/fixtures",
  "packages/k8s",
  "packages/design",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.base.json",
];
const e2eInputs = [
  [
    "manifest_smoke",
    [
      "deploy",
      "clusters",
      "scripts/ci/manifest-smoke*.ts",
      "packages/process",
      "package.json",
      "bun.lock",
      "bunfig.toml",
    ],
  ],
  [
    "bootstrap_iac",
    [
      "tools/bootstrap-iac",
      "tools/host-ops/src/versions.ts",
      "deploy/components/labels",
      "deploy/eso",
      "deploy/cnpg",
      "deploy/cert-manager",
      "deploy/plugin-barman-cloud",
      "deploy/image-policy",
      "deploy/operator-policies",
      "deploy/policies",
      "deploy/tailscale",
      "packages/process",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      "tsconfig.base.json",
    ],
  ],
  [
    "apps_iac",
    [
      "tools/apps-iac",
      "deploy/*/base/**",
      "clusters/home",
      "package.json",
      "bun.lock",
      "bunfig.toml",
    ],
  ],
  ["console_e2e", [...consoleE2eInputs, "packages/process", "oxfmt.config.ts"]],
  [
    "console_runtime_e2e",
    [
      ...consoleE2eInputs,
      "deploy/console/base/rbac.yaml",
      "packages/api",
      "packages/domain",
      "packages/personal-tasks",
      "packages/personal-tracker",
      "packages/telemetry",
      "packages/victoriametrics",
      ".dockerignore",
    ],
  ],
] as const;
// No Kind suite reads these, though they sit inside the directories above.
const e2eExclusions = [
  ":(exclude,glob)**/*.md",
  ":(exclude,glob)deploy/*/tests/**",
];

export const selectE2eChecks = Effect.fnUntraced(function* selectE2eChecks<
  E,
  R,
>(
  env: Environment,
  exec: (command: string, args: string[]) => Effect.Effect<string, E, R>
) {
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    return e2eInputs.map(([flag]) => flag);
  }
  // Retry E2E inputs that changed in an earlier push but never passed.
  const base =
    env.GITHUB_EVENT_NAME === "push"
      ? (yield* exec("gh", [
          "run",
          "list",
          "--workflow",
          "e2e.yaml",
          "--branch",
          "main",
          "--event",
          "push",
          "--status",
          "success",
          "--limit",
          "1",
          "--json",
          "headSha",
          "--jq",
          '.[0].headSha // ""',
        ])).trim()
      : (env.PR_BASE ?? "");
  if (
    !commitShaPattern.test(base) ||
    (yield* Effect.result(
      exec("git", ["merge-base", "--is-ancestor", base, "HEAD"])
    ))._tag === "Failure"
  ) {
    return e2eInputs.map(([flag]) => flag);
  }
  const changed = [];
  for (const [flag, paths] of e2eInputs) {
    const diff = yield* Effect.result(
      exec("git", [
        "diff",
        "--quiet",
        base,
        "HEAD",
        "--",
        ...sharedE2eInputs,
        ...paths,
        ...e2eExclusions,
      ])
    );
    if (diff._tag === "Failure") {
      changed.push(flag);
    }
  }
  return changed;
});

const appendScopeOutput = Effect.fnUntraced(function* appendScopeOutput(
  env: Environment,
  output: string
) {
  if (env.GITHUB_OUTPUT === undefined) {
    return yield* new WorkspaceGateFailure({
      message: "GITHUB_OUTPUT is required",
    });
  }
  if (output) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(env.GITHUB_OUTPUT, `${output}\n`, { flag: "a" });
  }
});

const NpmExit = Data.TaggedError("NpmExit")<{ readonly code: number }>;

interface NpmOptions {
  readonly cwd: string;
  readonly env: Environment;
}

const npm = Effect.fnUntraced(function* npm(
  options: NpmOptions,
  ...args: string[]
) {
  const spawner = yield* ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("npm", args, {
      ...options,
      stderr: "inherit",
      stdin: "inherit",
      stdout: "inherit",
    })
  );
  const status = yield* child.exitStatus;
  if (status._tag === "Signaled" || status.code !== 0) {
    return yield* new NpmExit({
      code: status._tag === "Signaled" ? 1 : status.code,
    });
  }
}, Effect.scoped);

// Most of an isolated run is re-importing effect for each file.
const vitestRun = ["exec", "--", "vitest", "run", "--no-isolate"];

const selectionSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const testManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    scripts: Schema.Struct({ test: Schema.optional(Schema.String) }),
  })
);

const runScoped = Effect.fnUntraced(function* runScoped(
  repo: string,
  operation: "test" | "typecheck",
  workspaces: readonly string[],
  options: NpmOptions
) {
  const raw = options.env.CI_WORKSPACES || "all";
  if (raw === "all") {
    return yield* operation === "test"
      ? npm(options, "test")
      : npm(options, "run", "typecheck");
  }
  const selected = yield* Effect.result(
    Schema.decodeEffect(selectionSchema)(raw)
  );
  if (
    selected._tag === "Failure" ||
    !selected.success.every((workspace) => workspaces.includes(workspace))
  ) {
    return yield* new WorkspaceGateFailure({
      message: "Invalid CI_WORKSPACES",
    });
  }
  if (selected.success.length === 0) {
    return;
  }
  if (operation === "typecheck") {
    return yield* npm(
      options,
      "exec",
      "--",
      "effect-tsgo",
      "tsc",
      "-b",
      "--incremental",
      ...selected.success
    );
  }

  const fs = yield* FileSystem.FileSystem;
  const projects: string[] = [];
  const native: string[] = [];
  for (const workspace of selected.success) {
    if (workspace === "apps/photos" && options.env.CI_PHOTOS === "true") {
      continue;
    }
    if (workspace === "deploy/deployer") {
      // Its Node tests run in validate via scripts/verify.sh.
      continue;
    }
    if (workspace === "scripts/ci") {
      yield* npm(options, "run", "test:ci-scripts");
      continue;
    }
    if (workspace === "tools/fetch-pinned") {
      projects.push("--project", "fetch-pinned");
      continue;
    }
    const manifest = yield* Schema.decodeEffect(testManifest)(
      yield* fs.readFileString(nodePath.join(repo, workspace, "package.json"))
    );
    if (manifest.scripts.test === "vitest run") {
      projects.push("--project", manifest.name);
    } else {
      native.push("--workspace", workspace);
    }
  }
  if (native.length > 0) {
    yield* npm(options, "test", ...native);
  }
  if (projects.length > 0) {
    yield* npm(options, ...vitestRun, ...projects);
  }
});

const formatScope = (
  base: string | null,
  scope: WorkspaceScope,
  selection: string,
  fixtureSuites: string,
  verifyScope: VerifyScope
) =>
  [
    `base=${base ?? ""}`,
    `workspaces=${selection}`,
    `console=${scope.console}`,
    `knowledge_postgres=${scope.knowledgePostgres}`,
    `photos=${scope.photos}`,
    `photos_runtime=${scope.photosRuntime}`,
    `renovate=${scope.renovate}`,
    `typescript_fixtures=${scope.typescriptFixtures}`,
    `fixture_suites=${fixtureSuites}`,
    `shell_fixtures=${scope.shellFixtures}`,
    `deployer=${scope.deployer}`,
    `verify_kustomize=${verifyScope.kustomize}`,
    `verify_personal_skills=${verifyScope.personalSkills}`,
  ].join("\n");

const encodeSelection = Schema.encodeSync(selectionSchema);

export const runWorkspaceGate = Effect.fnUntraced(function* runWorkspaceGate(
  repo: string,
  operation: string | undefined,
  { cwd, env }: NpmOptions
) {
  const exec = (command: string, args: string[]) =>
    runCommand(command, args, { cwd });
  if (operation === "e2e-scope") {
    const checks = yield* selectE2eChecks(env, exec);
    return yield* appendScopeOutput(
      env,
      checks.map((flag) => `${flag}=true`).join("\n")
    );
  }
  const {
    scopeForPaths,
    selectFixtureSuites,
    verifyScopeForPaths,
    workspaces,
  } = yield* loadWorkspaceScope(repo);
  if (operation === "scope") {
    const base = yield* resolveBaseCommit(env, exec);
    const changed = yield* changedPaths(base, exec);
    const paths =
      base && changed
        ? yield* attributeSharedPaths(base, changed, exec).pipe(
            Effect.catch(() =>
              Console.warn(
                "Could not attribute shared files; running their full scope"
              ).pipe(Effect.as(changed))
            )
          )
        : changed;
    const scope = scopeForPaths(paths);
    const selection =
      scope.workspaces === "all" ? "all" : encodeSelection(scope.workspaces);
    yield* Console.log(
      `Workspace checks: ${selection}; Console browser and build: ${scope.console}`
    );
    const output = formatScope(
      base,
      scope,
      selection,
      selectFixtureSuites(paths),
      verifyScopeForPaths(changed, scope.workspaces)
    );
    yield* Console.log(output);
    yield* appendScopeOutput(env, output);
  } else if (operation === "test" || operation === "typecheck") {
    // Many tests start Node subprocesses that compile the same modules.
    yield* runScoped(repo, operation, workspaces, {
      cwd,
      env: {
        ...env,
        NODE_COMPILE_CACHE:
          env.NODE_COMPILE_CACHE ||
          nodePath.join(tmpdir(), "node-compile-cache"),
      },
    });
  } else {
    return yield* new WorkspaceGateFailure({
      message: "Expected scope, e2e-scope, test or typecheck",
    });
  }
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    runWorkspaceGate(repoRoot, process.argv[2], {
      cwd: process.cwd(),
      env: process.env,
    }).pipe(
      Effect.catchTag("NpmExit", ({ code }) => setExitCode(code)),
      Effect.provide(NodeServices.layer)
    )
  );
}
