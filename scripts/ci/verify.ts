import { randomBytes } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import {
  Console,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { K8sObject } from "./verify-checks.ts";
import {
  checkDeployerCadence,
  checkFactoryProfiles,
  checkKustomizeLayout,
  checkSandboxEgressOverlap,
  checkServiceAccounts,
  checkTailnetExposure,
  checkThirdPartyImageDigests,
  findForeignHomelabImages,
  findHardCodedTailnetLines,
  findVendorIpCidrs,
  parseGitOwner,
  parseRenderedYaml,
} from "./verify-checks.ts";
import {
  hasLocalRenderInputs,
  renderTreeIndex,
} from "./verify-kustomize-scope.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export class VerifyFailure extends Data.TaggedError("VerifyFailure")<{
  readonly message: string;
}> {}

const fail = (message: string): VerifyFailure => new VerifyFailure({ message });

const gitleaksReport = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ File: Schema.String, RuleID: Schema.String }))
);

const isExecutable = Effect.fnUntraced(
  function* isExecutable(file: string) {
    const info = yield* Effect.tryPromise({
      catch: () => fail(`cannot stat ${file}`),
      try: () => stat(file),
    });
    if (!info.isFile()) {
      return false;
    }
    yield* Effect.tryPromise({
      catch: () => fail(`cannot access ${file}`),
      try: () => access(file, constants.X_OK),
    });
    return true;
  },
  Effect.orElseSucceed(() => false)
);

export interface ExecResult {
  readonly exitCode: number;
  readonly output: string;
}

export interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
}

export interface VerifyToolsService {
  readonly exec: (
    command: string,
    args: readonly string[],
    options?: ExecOptions
  ) => Effect.Effect<ExecResult>;
  readonly hasExecutable: (command: string) => Effect.Effect<boolean>;
}

export const VerifyTools = Context.Service<VerifyToolsService>(
  "homelab/VerifyTools"
);

export const VerifyToolsLive = Layer.effect(
  VerifyTools,
  Effect.gen(function* makeTools() {
    const spawner = yield* ChildProcessSpawner;
    return VerifyTools.of({
      exec: (command, args, options) =>
        Effect.scoped(
          Effect.gen(function* runCmd() {
            const child = ChildProcess.make(command, [...args], {
              cwd: options?.cwd ?? REPO_ROOT,
              ...(options?.env === undefined ? {} : { env: options.env }),
              extendEnv: true,
              forceKillAfter: "2 seconds",
              stderr: "pipe",
              stdout: "pipe",
            });
            const handle = yield* spawner.spawn(child);
            return yield* Effect.all(
              {
                exitCode: handle.exitCode,
                output: handle.all.pipe(Stream.decodeText(), Stream.mkString),
              },
              { concurrency: "unbounded" }
            );
          })
        ).pipe(
          Effect.orElseSucceed(() => ({
            exitCode: 1,
            output: `failed to spawn ${command}\n`,
          }))
        ),
      hasExecutable: (command) =>
        Effect.forEach(
          (process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
          (dir) => isExecutable(path.resolve(REPO_ROOT, dir, command)),
          { concurrency: "unbounded" }
        ).pipe(Effect.map((found) => found.some(Boolean))),
    });
  })
);

const resolveJobs = (
  raw: string | undefined,
  fallback = availableParallelism()
): number => {
  if (raw !== undefined && /^[1-9]\d*$/u.test(raw.trim())) {
    return Math.trunc(Number(raw.trim()));
  }
  return Math.max(1, fallback || 4);
};

const chunkArray = <T>(
  items: readonly T[],
  size: number
): readonly (readonly T[])[] => {
  const out: (readonly T[])[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
};

const randAlnum = (length: number): string => {
  let result = "";
  while (result.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) {
        result += ALNUM[byte % ALNUM.length];
        if (result.length === length) {
          break;
        }
      }
    }
  }
  return result;
};

const trimTrailingNewline = (text: string): string =>
  text.endsWith("\n") ? text.slice(0, -1) : text;

const pushOutput = (log: string[], output: string): void => {
  if (output.length > 0) {
    log.push(trimTrailingNewline(output));
  }
};

const gitLsFiles = Effect.fnUntraced(function* gitLsFiles(
  root: string,
  args: readonly string[]
) {
  const proc = yield* Process;
  const result = yield* proc
    .run({ args: ["ls-files", "-z", ...args], command: "git", cwd: root })
    .pipe(
      Effect.mapError((err) => fail(`git ls-files failed: ${err.message}`))
    );
  if (result.exitCode !== 0) {
    return yield* fail(`git ls-files failed (exit ${result.exitCode})`);
  }
  return result.stdout.split("\0").filter(Boolean);
});

const readFileIfRegular = (
  fs: FileSystem.FileSystem,
  fullPath: string
): Effect.Effect<string | null> =>
  fs.stat(fullPath).pipe(
    Effect.flatMap((info) =>
      info.type === "File" ? fs.readFileString(fullPath) : Effect.succeed(null)
    ),
    Effect.orElseSucceed(() => null)
  );

const isDirectory = (
  fs: FileSystem.FileSystem,
  fullPath: string
): Effect.Effect<boolean> =>
  fs.stat(fullPath).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false)
  );

const isFile = (
  fs: FileSystem.FileSystem,
  fullPath: string
): Effect.Effect<boolean> =>
  fs.stat(fullPath).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false)
  );

const readDirSafe = (
  fs: FileSystem.FileSystem,
  dirPath: string
): Effect.Effect<readonly string[]> =>
  fs.readDirectory(dirPath).pipe(Effect.orElseSucceed(() => [] as string[]));

const compareAscii = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

const optionalTool = Effect.fnUntraced(function* optionalTool(
  name: string,
  env: NodeJS.ProcessEnv,
  log: string[]
) {
  const tools = yield* VerifyTools;
  if (yield* tools.hasExecutable(name)) {
    return true;
  }
  if (env.CI) {
    return yield* fail(
      `${name} not installed (node tools/fetch-pinned/src/main.ts install ci-tools --bindir <dir>)`
    );
  }
  log.push(`  SKIP: ${name} not installed`);
  return false;
});

interface VerifyContext {
  readonly env: NodeJS.ProcessEnv;
  readonly jobs: number;
  readonly owner: string;
  readonly root: string;
}

const checkShellcheck = Effect.fn("verify.shellcheck")(
  function* checkShellcheck(ctx: VerifyContext, log: string[]) {
    const tools = yield* VerifyTools;
    const scripts = yield* gitLsFiles(ctx.root, ["*.sh"]);
    log.push(`==> shellcheck (${scripts.length} scripts)`);
    if (scripts.length === 0) {
      return;
    }
    const batches = chunkArray(scripts, 16);
    const results = yield* Effect.forEach(
      batches,
      (batch) =>
        tools.exec("shellcheck", ["-S", "warning", ...batch], {
          cwd: ctx.root,
        }),
      { concurrency: ctx.jobs }
    );
    let failed = false;
    for (const res of results) {
      pushOutput(log, res.output);
      if (res.exitCode !== 0) {
        failed = true;
      }
    }
    if (failed) {
      return yield* fail("shell script lint");
    }
  }
);

const checkTypeScriptGates = Effect.fnUntraced(function* checkTypeScriptGates(
  ctx: VerifyContext,
  log: string[]
) {
  const tools = yield* VerifyTools;
  const fs = yield* FileSystem.FileSystem;
  log.push("==> TypeScript gates (self-tested)");
  const runTsSlop = ctx.env.VERIFY_TS_SLOP !== "false";
  const hasTsApi =
    runTsSlop &&
    (yield* isDirectory(
      fs,
      path.join(ctx.root, "node_modules/typescript-api")
    ));
  const [boundariesRes, lockSyncRes, tsSlopRes] = yield* Effect.all(
    [
      tools.exec("node", ["scripts/ci/boundaries.ts"], { cwd: ctx.root }),
      tools.exec("node", ["scripts/ci/lock-sync.ts"], { cwd: ctx.root }),
      hasTsApi
        ? tools.exec("node", ["scripts/ci/ts-slop.ts"], { cwd: ctx.root })
        : Effect.succeed(null),
    ],
    { concurrency: "unbounded" }
  );

  pushOutput(log, boundariesRes.output);
  if (boundariesRes.exitCode !== 0) {
    return yield* fail("package boundary gate");
  }
  pushOutput(log, lockSyncRes.output);
  if (lockSyncRes.exitCode !== 0) {
    return yield* fail("lockfile completeness gate");
  }
  if (!runTsSlop) {
    log.push("  SKIP: anti-slop gate (VERIFY_TS_SLOP=false)");
  } else if (tsSlopRes === null) {
    log.push(
      "  SKIP: anti-slop gate (run bun install; the check job runs it too)"
    );
  } else {
    pushOutput(log, tsSlopRes.output);
    if (tsSlopRes.exitCode !== 0) {
      return yield* fail("anti-slop gate");
    }
  }
});

const checkOptionalLinters = Effect.fnUntraced(function* checkOptionalLinters(
  ctx: VerifyContext,
  log: string[]
) {
  const tools = yield* VerifyTools;

  log.push("==> hadolint (Dockerfiles)");
  if (yield* optionalTool("hadolint", ctx.env, log)) {
    const dockerfiles = yield* gitLsFiles(ctx.root, ["*Dockerfile"]);
    if (dockerfiles.length > 0) {
      const res = yield* tools.exec(
        "hadolint",
        ["--config", ".hadolint.yaml", ...dockerfiles],
        { cwd: ctx.root }
      );
      pushOutput(log, res.output);
      if (res.exitCode !== 0) {
        return yield* fail("Dockerfile lint");
      }
    }
  }

  log.push("==> actionlint (workflows)");
  if (yield* optionalTool("actionlint", ctx.env, log)) {
    const res = yield* tools.exec("actionlint", [], { cwd: ctx.root });
    pushOutput(log, res.output);
    if (res.exitCode !== 0) {
      return yield* fail("workflow lint");
    }
  }

  log.push("==> zizmor (workflow security)");
  if (yield* optionalTool("zizmor", ctx.env, log)) {
    const res = yield* tools.exec(
      "zizmor",
      ["--offline", "--quiet", ".github/workflows"],
      { cwd: ctx.root }
    );
    pushOutput(log, res.output);
    if (res.exitCode !== 0) {
      return yield* fail("workflow security lint");
    }
  }
});

const checkStaticPolicies = Effect.fnUntraced(function* checkStaticPolicies(
  ctx: VerifyContext,
  log: string[]
) {
  const fs = yield* FileSystem.FileSystem;

  log.push("==> kustomize layout");
  const kustomizeFiles = yield* gitLsFiles(ctx.root, [
    "--",
    "deploy/*kustomization.yaml",
  ]);
  const contents = new Map<string, string>();
  yield* Effect.forEach(
    kustomizeFiles,
    (file) =>
      fs.readFileString(path.join(ctx.root, file)).pipe(
        Effect.tap((content) =>
          Effect.sync(() => {
            contents.set(file, content);
          })
        ),
        Effect.asVoid,
        Effect.mapError((err) => fail(`cannot read ${file}: ${err.message}`))
      ),
    { concurrency: ctx.jobs }
  );
  const layoutProblems = checkKustomizeLayout(
    kustomizeFiles,
    (file) => contents.get(file) ?? ""
  );
  if (layoutProblems.length > 0) {
    return yield* fail(layoutProblems[0] ?? "kustomize layout");
  }
});

const checkStaticScans = Effect.fnUntraced(function* checkStaticScans(
  ctx: VerifyContext,
  log: string[]
) {
  const fs = yield* FileSystem.FileSystem;

  log.push("==> no hard-coded personal tailnet DNS suffix");
  const tailnetFiles = yield* gitLsFiles(ctx.root, [
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "scripts",
    "deploy",
    "apps",
    "bootstrap",
    "examples",
    "docs",
    "README.md",
  ]);
  const tailnetHits = (yield* Effect.forEach(
    tailnetFiles,
    (file) =>
      readFileIfRegular(fs, path.join(ctx.root, file)).pipe(
        Effect.map((content) =>
          content === null ? [] : findHardCodedTailnetLines(file, content)
        )
      ),
    { concurrency: ctx.jobs }
  )).flat();
  if (tailnetHits.length > 0) {
    log.push(...tailnetHits);
    return yield* fail("hard-coded tailnet DNS suffix committed");
  }

  log.push("==> no vendor IP ranges in NetworkPolicies");
  const deployYamlFiles = (yield* gitLsFiles(ctx.root, [
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "deploy",
  ])).filter((file) => file.endsWith(".yaml") || file.endsWith(".yml"));
  const vendorIpHits = (yield* Effect.forEach(
    deployYamlFiles,
    (file) =>
      readFileIfRegular(fs, path.join(ctx.root, file)).pipe(
        Effect.map((content) =>
          content === null ? [] : findVendorIpCidrs(file, content)
        )
      ),
    { concurrency: ctx.jobs }
  )).flat();
  if (vendorIpHits.length > 0) {
    log.push(...vendorIpHits);
    return yield* fail(
      "vendor IP range in deploy/ (use public-minus-private egress)"
    );
  }

  log.push("==> homelab image references match the published namespace");
  const imageFiles = yield* gitLsFiles(ctx.root, [
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "deploy",
    "apps",
    "examples",
    "scripts",
  ]);
  const foreignImageHits = (yield* Effect.forEach(
    imageFiles,
    (file) =>
      readFileIfRegular(fs, path.join(ctx.root, file)).pipe(
        Effect.map((content) =>
          content === null
            ? []
            : findForeignHomelabImages(file, content, ctx.owner)
        )
      ),
    { concurrency: ctx.jobs }
  )).flat();
  if (foreignImageHits.length > 0) {
    return yield* fail(
      foreignImageHits[0] ?? "foreign homelab image reference"
    );
  }
});

const checkStatic = Effect.fn("verify.static")(function* checkStatic(
  ctx: VerifyContext,
  log: string[]
) {
  yield* checkTypeScriptGates(ctx, log);
  yield* checkOptionalLinters(ctx, log);
  yield* checkStaticPolicies(ctx, log);
  yield* checkStaticScans(ctx, log);
});

const checkPersonalSkills = Effect.fn("verify.personalSkills")(
  function* checkPersonalSkills(ctx: VerifyContext, log: string[]) {
    if (ctx.env.VERIFY_PERSONAL_SKILLS === "false") {
      log.push(
        "  SKIP: personal-skills fixture contract (no relevant changes)"
      );
      return;
    }
    const tools = yield* VerifyTools;
    log.push("==> personal-skills fixture contract");
    const skillsRes = yield* tools.exec(
      "npm",
      ["--prefix", "tools/personal-skills", "test"],
      { cwd: ctx.root }
    );
    pushOutput(log, skillsRes.output);
    if (skillsRes.exitCode !== 0) {
      return yield* fail(
        "personal-skills contract (run npm --prefix tools/personal-skills test)"
      );
    }
  }
);

const discoverKustomizeDirs = Effect.fnUntraced(function* discoverKustomizeDirs(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const candidates: string[] = [];

  const deployEntries = (yield* readDirSafe(
    fs,
    path.join(root, "deploy")
  )).toSorted(compareAscii);
  for (const name of deployEntries) {
    candidates.push(`deploy/${name}/base`);
  }
  candidates.push("clusters/home", "deploy/victoriametrics/notify");
  for (const name of deployEntries) {
    candidates.push(`deploy/${name}/trial`);
  }
  for (const name of deployEntries) {
    const trialDir = path.join(root, "deploy", name, "trial");
    if (yield* isDirectory(fs, trialDir)) {
      const subEntries = (yield* readDirSafe(fs, trialDir)).toSorted(
        compareAscii
      );
      for (const sub of subEntries) {
        candidates.push(`deploy/${name}/trial/${sub}`);
      }
    }
  }

  const found: string[] = [];
  for (const dir of candidates) {
    if (yield* isFile(fs, path.join(root, dir, "kustomization.yaml"))) {
      found.push(dir);
    }
  }
  return found;
});

const extractApiCidrs = (policy: K8sObject): readonly unknown[] => {
  const egressList = Array.isArray(policy.spec?.egress)
    ? policy.spec.egress
    : [];
  const firstEgress = Predicate.isObject(egressList[0])
    ? (egressList[0] as Record<string, unknown>)
    : {};
  const toList = Array.isArray(firstEgress.to) ? firstEgress.to : [];
  return toList.map((peer: unknown) => {
    const ipBlock = Predicate.isObject(peer) && peer.ipBlock;
    return Predicate.isObject(ipBlock) ? ipBlock.cidr : undefined;
  });
};

const checkRenderedReferences = Effect.fnUntraced(
  function* checkRenderedReferences(
    allDocs: readonly K8sObject[],
    owner: string,
    log: string[]
  ) {
    log.push("==> rendered references");
    const checks: readonly (readonly [readonly string[], string])[] = [
      [
        checkServiceAccounts(allDocs),
        "pod template references a missing ServiceAccount",
      ],
      [
        checkFactoryProfiles(allDocs),
        "factory profile without its own NetworkPolicy",
      ],
      [
        checkSandboxEgressOverlap(allDocs),
        "sandbox pod selected by both the baseline and a factory egress policy",
      ],
      [
        checkThirdPartyImageDigests(allDocs, `ghcr.io/${owner}/homelab/`),
        "third-party image without a digest",
      ],
    ];
    for (const [problems, message] of checks) {
      if (problems.length > 0) {
        for (const problem of problems) {
          log.push(`  ${problem}`);
        }
        return yield* fail(message);
      }
    }
  }
);

const checkNodeIpReplacement = Effect.fnUntraced(
  function* checkNodeIpReplacement(
    ctx: VerifyContext,
    homeYaml: string | undefined,
    homeDocs: readonly K8sObject[],
    consoleTrialDocs: readonly K8sObject[],
    log: string[]
  ) {
    const fs = yield* FileSystem.FileSystem;
    log.push("==> node IP replacement");
    if (homeYaml !== undefined) {
      const homeLines = homeYaml.split(/\r?\n/u);
      const placeholderHits: string[] = [];
      for (let i = 0; i < homeLines.length; i += 1) {
        const line = homeLines[i] ?? "";
        if (/cidr: 127\.0\.0\.1\/32/u.test(line)) {
          placeholderHits.push(`${i + 1}:${line}`);
        }
      }
      if (placeholderHits.length > 0) {
        log.push(...placeholderHits);
        return yield* fail(
          "node IP placeholder left in the rendered NetworkPolicies"
        );
      }
    }

    const nodeYaml = yield* fs
      .readFileString(path.join(ctx.root, "clusters/home/node/node.yaml"))
      .pipe(
        Effect.mapError((err) =>
          fail(`cannot read clusters/home/node/node.yaml: ${err.message}`)
        )
      );
    const nodeDocs = yield* Effect.try({
      catch: (err) => fail(`cannot parse node.yaml: ${String(err)}`),
      try: () => parseRenderedYaml(nodeYaml),
    });
    const endpoints = ["ip", "server-2", "server-3", "api-vip"].map(
      (key) => nodeDocs[0]?.data?.[key]
    );
    if (!endpoints.every((ip) => typeof ip === "string" && isIPv4(ip))) {
      return yield* fail(
        "node.yaml must specify IPv4 addresses for all API destinations"
      );
    }
    const expected = ["10.43.0.1/32", ...endpoints.map((ip) => `${ip}/32`)];
    for (const [scope, docs] of [
      ["home", homeDocs],
      ["Console trial", consoleTrialDocs],
    ] as const) {
      const policies = docs.filter(
        (doc) =>
          doc.kind === "NetworkPolicy" &&
          doc.metadata?.labels?.["homelab.gwkline.io/kube-api-egress"] ===
            "true"
      );
      if (policies.length === 0) {
        return yield* fail(`${scope} has no Kubernetes API egress policies`);
      }
      for (const policy of policies) {
        const actual = extractApiCidrs(policy);
        if (
          actual.length !== expected.length ||
          !expected.every((cidr, i) => actual[i] === cidr)
        ) {
          return yield* fail(
            `${scope} API egress policy ${policy.metadata?.name} does not match node.yaml`
          );
        }
      }
    }
  }
);

const canSkipKustomize = Effect.fnUntraced(
  function* canSkipKustomize(ctx: VerifyContext) {
    if (ctx.env.VERIFY_KUSTOMIZE !== "false") {
      return false;
    }
    const fs = yield* FileSystem.FileSystem;
    const entries = yield* gitLsFiles(ctx.root, ["--stage"]);
    const index = renderTreeIndex(entries);
    if (index === null) {
      return false;
    }
    const local = yield* Effect.forEach(
      index.configs,
      (file) =>
        fs.readFileString(path.join(ctx.root, file)).pipe(
          Effect.flatMap((content) =>
            Effect.try({
              catch: () => fail(`could not scope Kustomize manifest ${file}`),
              try: () => hasLocalRenderInputs(file, content, index),
            })
          )
        ),
      { concurrency: ctx.jobs }
    );
    return local.every(Boolean);
  },
  Effect.orElseSucceed(() => false)
);

const checkKustomize = Effect.fn("verify.kustomize")(function* checkKustomize(
  ctx: VerifyContext,
  log: string[]
) {
  if (yield* canSkipKustomize(ctx)) {
    log.push("  SKIP: Kustomize builds and contracts (no relevant changes)");
    return;
  }
  const proc = yield* Process;
  const tools = yield* VerifyTools;

  log.push("==> kustomize builds");
  const kDirs = yield* discoverKustomizeDirs(ctx.root);
  const renders = yield* Effect.forEach(
    kDirs,
    (dir) =>
      proc
        .run({
          args: ["kustomize", dir],
          command: "kubectl",
          cwd: ctx.root,
          timeoutMs: 60_000,
        })
        .pipe(
          Effect.mapError((err) =>
            fail(`kustomize build: ${dir}: ${err.message}`)
          ),
          Effect.flatMap((res) =>
            res.exitCode === 0
              ? Effect.succeed({ dir, yaml: res.stdout })
              : Effect.fail(fail(`kustomize build: ${dir}`))
          )
        ),
    { concurrency: ctx.jobs }
  );

  const docsByDir = new Map<string, readonly K8sObject[]>();
  const allDocs: K8sObject[] = [];
  for (const render of renders) {
    const parsed = yield* Effect.try({
      catch: (err) =>
        fail(`render YAML to JSON (${render.dir}): ${String(err)}`),
      try: () => parseRenderedYaml(render.yaml),
    });
    docsByDir.set(render.dir, parsed);
    allDocs.push(...parsed);
  }

  yield* checkRenderedReferences(allDocs, ctx.owner, log);
  yield* checkNodeIpReplacement(
    ctx,
    renders.find((r) => r.dir === "clusters/home")?.yaml,
    docsByDir.get("clusters/home") ?? [],
    docsByDir.get("deploy/console/trial") ?? [],
    log
  );

  if (!checkDeployerCadence(allDocs)) {
    return yield* fail("deployer cadence and Job deadlines");
  }

  log.push("==> tailscale exposure declares hostname + required tags");
  const tailnetProblems = checkTailnetExposure(allDocs);
  if (tailnetProblems.length > 0) {
    log.push(`  ${tailnetProblems.join(", ")}`);
    return yield* fail("unexpected tailnet exposure");
  }

  log.push("==> Console Knowledge access and tailscale exposure contracts");
  // One Vitest process: a second startup costs more than either suite.
  const contractRes = yield* tools.exec(
    "./node_modules/.bin/vitest",
    [
      "run",
      "--root",
      "deploy",
      "policies/tests/console-knowledge.test.ts",
      "tailscale/tests",
      // The other check groups need the cores; workers only duplicate imports.
      "--maxWorkers=1",
      "--no-isolate",
    ],
    { cwd: ctx.root }
  );
  pushOutput(log, contractRes.output);
  if (contractRes.exitCode !== 0) {
    return yield* fail(
      "Console Knowledge access or tailscale exposure contract"
    );
  }
});

const checkDeployer = Effect.fn("verify.deployer")(function* checkDeployer(
  ctx: VerifyContext,
  log: string[]
) {
  if (ctx.env.VERIFY_DEPLOYER === "false") {
    log.push("  SKIP: deployer tests (no relevant changes)");
    return;
  }
  const fs = yield* FileSystem.FileSystem;
  const tools = yield* VerifyTools;
  log.push("==> deployer tests");
  const testDir = path.join(ctx.root, "deploy/deployer/tests");
  const testFiles = (yield* readDirSafe(fs, testDir))
    .filter((name) => name.endsWith(".test.ts"))
    .toSorted(compareAscii)
    .map((name) => `deploy/deployer/tests/${name}`);
  const res = yield* Effect.scoped(
    Effect.gen(function* runDeployerTests() {
      // The suites start Node once per faked command, so share compiled code.
      const cache = yield* fs
        .makeTempDirectoryScoped({ prefix: "homelab-compile-cache-" })
        .pipe(
          Effect.mapError((err) =>
            fail(`cannot create temp dir: ${err.message}`)
          )
        );
      return yield* tools.exec("node", ["--test", ...testFiles], {
        cwd: ctx.root,
        env: { NODE_COMPILE_CACHE: cache },
      });
    })
  );
  pushOutput(log, res.output);
  if (res.exitCode !== 0) {
    return yield* fail("deployer tests");
  }
});

const checkGitleaks = Effect.fn("verify.gitleaks")(function* checkGitleaks(
  ctx: VerifyContext,
  log: string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const tools = yield* VerifyTools;

  yield* Effect.scoped(
    Effect.gen(function* runGitleaks() {
      const work = yield* fs
        .makeTempDirectoryScoped({ prefix: "homelab-verify-" })
        .pipe(
          Effect.mapError((err) =>
            fail(`cannot create temp dir: ${err.message}`)
          )
        );

      log.push(
        "==> gitleaks rules catch the credential formats this repo handles"
      );
      const canaryDir = path.join(work, "canary");
      yield* fs
        .makeDirectory(canaryDir, { recursive: true })
        .pipe(Effect.mapError((err) => fail(`mkdir canary: ${err.message}`)));

      const canaries: readonly (readonly [string, string])[] = [
        ["1password-service-account-token", `ops_eyJ${randAlnum(300)}\n`],
        ["github-app-token", `ghs_${randAlnum(36)}\n`],
        ["openrouter-api-key", `sk-or-v1-${randomBytes(32).toString("hex")}\n`],
        ["anthropic-oauth-token", `sk-ant-oat01-${randAlnum(93)}AA\n`],
        [
          "tailscale-key",
          `tskey-client-k${randAlnum(12)}CNTRL-${randAlnum(33)}\n`,
        ],
      ];

      yield* Effect.forEach(
        canaries,
        ([rule, token]) =>
          fs
            .writeFileString(path.join(canaryDir, rule), token)
            .pipe(
              Effect.mapError((err) =>
                fail(`write canary ${rule}: ${err.message}`)
              )
            ),
        { concurrency: "unbounded", discard: true }
      );

      // One scan for all rules: gitleaks startup costs more than the scan.
      const report = path.join(work, "canary-report.json");
      const canaryRes = yield* tools.exec(
        "gitleaks",
        [
          "dir",
          "--config",
          ".gitleaks.toml",
          ...canaries.flatMap(([rule]) => ["--enable-rule", rule]),
          "--no-banner",
          "--log-level",
          "error",
          "--redact",
          "--report-format",
          "json",
          "--report-path",
          report,
          "--exit-code",
          "42",
          canaryDir,
        ],
        { cwd: ctx.root }
      );
      if (canaryRes.exitCode !== 42) {
        pushOutput(log, canaryRes.output);
        return yield* fail(
          `gitleaks canary scan found nothing to flag (exit ${canaryRes.exitCode})`
        );
      }
      const findings = yield* fs.readFileString(report).pipe(
        Effect.flatMap(Schema.decodeEffect(gitleaksReport)),
        Effect.mapError((err) =>
          fail(`cannot read the gitleaks canary report: ${err.message}`)
        )
      );
      const flagged = new Set(
        findings.map(
          (finding) => `${path.basename(finding.File)} ${finding.RuleID}`
        )
      );
      for (const [rule] of canaries) {
        if (!flagged.has(`${rule} ${rule}`)) {
          return yield* fail(`gitleaks rule ${rule} does not flag its format`);
        }
      }

      log.push("==> secret scan (gitleaks, working tree)");
      const treeDir = path.join(work, "tree");
      yield* fs
        .makeDirectory(treeDir, { recursive: true })
        .pipe(Effect.mapError((err) => fail(`mkdir tree: ${err.message}`)));

      const workingFiles = yield* gitLsFiles(ctx.root, [
        "--cached",
        "--others",
        "--exclude-standard",
      ]);

      yield* Effect.forEach(
        workingFiles,
        (rel) =>
          Effect.gen(function* copyOne() {
            const src = path.join(ctx.root, rel);
            if (!(yield* isFile(fs, src))) {
              return;
            }
            const dst = path.join(treeDir, rel);
            yield* fs
              .makeDirectory(path.dirname(dst), { recursive: true })
              .pipe(
                Effect.mapError((err) =>
                  fail(`mkdir for ${rel}: ${err.message}`)
                )
              );
            yield* fs
              .copyFile(src, dst)
              .pipe(
                Effect.mapError((err) =>
                  fail(`copy ${rel} for gitleaks: ${err.message}`)
                )
              );
          }),
        { concurrency: ctx.jobs }
      );

      const scanRes = yield* tools.exec(
        "gitleaks",
        [
          "dir",
          "--config",
          path.join(ctx.root, ".gitleaks.toml"),
          "--no-banner",
          "--no-color",
          "--redact",
          "-v",
          "--log-level",
          "warn",
          ".",
        ],
        { cwd: treeDir }
      );
      pushOutput(log, scanRes.output);
      if (scanRes.exitCode !== 0) {
        return yield* fail("secret-looking string in working tree");
      }
    })
  );
});

const checkGitHistory = Effect.fn("verify.gitHistory")(
  function* checkGitHistory(ctx: VerifyContext, log: string[]) {
    // CI only: it needs full history, and runs beside the other groups.
    if (ctx.env.VERIFY_HISTORY_SCAN !== "true") {
      return;
    }
    const tools = yield* VerifyTools;
    log.push("==> secret scan (gitleaks, git history, first-parent mainline)");
    const res = yield* tools.exec(
      "gitleaks",
      [
        "git",
        "--log-opts=--first-parent",
        "--config",
        ".gitleaks.toml",
        "--redact",
      ],
      { cwd: ctx.root }
    );
    pushOutput(log, res.output);
    if (res.exitCode !== 0) {
      return yield* fail("secret-looking string in git history");
    }
  }
);

interface GroupOutcome {
  readonly failure: string | null;
  readonly lines: readonly string[];
  readonly name: string;
}

const runGroup = (
  name: string,
  effect: (
    log: string[]
  ) => Effect.Effect<
    void,
    VerifyFailure,
    Process | VerifyToolsService | FileSystem.FileSystem
  >
): Effect.Effect<
  GroupOutcome,
  never,
  Process | VerifyToolsService | FileSystem.FileSystem
> =>
  Effect.gen(function* runBuffered() {
    const lines: string[] = [];
    const failure = yield* effect(lines).pipe(
      Effect.as(null as string | null),
      Effect.catch((error) => Effect.succeed(error.message))
    );
    return { failure, lines, name };
  });

export interface RunVerifyOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly root?: string;
}

export const runVerify = Effect.fn("runVerify")(function* runVerify(
  options: RunVerifyOptions
) {
  const root = options.root ?? REPO_ROOT;
  const proc = yield* Process;
  const remoteRes = yield* proc
    .run({ args: ["remote", "get-url", "origin"], command: "git", cwd: root })
    .pipe(
      Effect.mapError((err) =>
        fail(`git remote get-url origin: ${err.message}`)
      )
    );
  const owner = parseGitOwner(remoteRes.stdout);
  if (!owner) {
    return yield* fail("could not determine repository owner from origin URL");
  }

  const ctx: VerifyContext = {
    env: options.env,
    jobs: resolveJobs(options.env.VERIFY_JOBS),
    owner,
    root,
  };

  const outcomes = yield* Effect.all(
    [
      runGroup("shellcheck", (log) => checkShellcheck(ctx, log)),
      runGroup("static", (log) => checkStatic(ctx, log)),
      runGroup("personal-skills", (log) => checkPersonalSkills(ctx, log)),
      runGroup("kustomize", (log) => checkKustomize(ctx, log)),
      runGroup("deployer", (log) => checkDeployer(ctx, log)),
      runGroup("gitleaks", (log) => checkGitleaks(ctx, log)),
      runGroup("git-history", (log) => checkGitHistory(ctx, log)),
    ],
    { concurrency: "unbounded" }
  );

  let failed = false;
  for (const outcome of outcomes) {
    for (const line of outcome.lines) {
      yield* Console.log(line);
    }
    if (outcome.failure !== null) {
      yield* Console.error(`FAIL: ${outcome.failure}`);
      failed = true;
    }
  }

  if (failed) {
    return yield* fail("one or more verification checks failed");
  }

  yield* Console.log("ALL CHECKS PASSED");
});

const isMain = (): boolean => {
  const [, entry] = process.argv;
  if (!entry) {
    return false;
  }
  return pathToFileURL(realpathSync(entry)).href === import.meta.url;
};

if (isMain()) {
  const layer = Layer.mergeAll(
    NodeServices.layer,
    Layer.merge(ProcessLive, VerifyToolsLive).pipe(
      Layer.provide(NodeServices.layer)
    )
  );
  NodeRuntime.runMain(
    runVerify({ env: process.env }).pipe(
      Effect.provide(layer),
      Effect.matchEffect({
        onFailure: () =>
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        onSuccess: () => Effect.void,
      })
    )
  );
}
