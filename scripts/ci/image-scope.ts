import { isDeepStrictEqual } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Schema } from "effect";
import YAML from "yaml";

import { isMain, runCommand } from "./gate-cli.ts";

interface Image {
  customIgnore?: boolean;
  dir: string;
  dockerfile: string;
}

type ReadAt = (ref: "base" | "head", path: string) => string | undefined;
type Manifest = Record<string, unknown> & {
  scripts?: Record<string, string>;
  workspaces?: unknown;
};
export type Lock = Record<string, unknown> & {
  lockfileVersion?: number;
  packages?: Record<string, unknown>;
  workspaces?: Record<string, { name?: string } | undefined>;
};

const rootManifest = "package.json";
const lockfile = "bun.lock";
const releaseWorkflow = ".github/workflows/release.yaml";
const releaseTitle = /^release (?<sha>[a-f0-9]{40})$/u;
const commitSha = /^[a-f0-9]{40}$/u;
const releaseRuns = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      attempt: Schema.Int,
      conclusion: Schema.String,
      databaseId: Schema.Int,
      displayTitle: Schema.String,
      status: Schema.String,
    })
  )
);
const successfulCiRuns = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ event: Schema.String, headSha: Schema.String }))
);
const eligibleCiEvents = new Set(["push", "workflow_dispatch", "schedule"]);
const imageSelection = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ dir: Schema.String, name: Schema.String }))
);
const ciScript =
  /^(?:test|lint|lint:fix|format|format:check|typecheck)$|^test:/u;
// Keep exclusions in sync with the root .dockerignore.
const excluded =
  /(?:^|\/)(?:tests|e2e)\/|(?:^|\/)README\.md$|\.(?:test|spec)\./u;
const within = (path: string, source: string) =>
  path === source || path.startsWith(`${source}/`);

const hasContextMount = (line: string) =>
  /^\s*RUN\s+--/iu.test(line) &&
  [...line.matchAll(/--mount=(?<mount>\S+)/gu)].some((match) => {
    const options = match.groups?.mount?.split(",") ?? [];
    return (
      !options.some((option) => option.startsWith("from=")) &&
      !options.some((option) =>
        /^type=(?:cache|tmpfs|secret|ssh)$/u.test(option)
      )
    );
  });

// Keep unknown Dockerfile syntax conservative rather than silently losing inputs.
const sourcesFor = (dockerfile: string) => {
  const sources = [];
  for (const line of dockerfile.replaceAll(/\\\r?\n/gu, " ").split(/\r?\n/u)) {
    const copy = line.match(/^\s*(?:ADD|COPY)\s+(?<copy>.+)/iu)?.groups?.copy;
    if (copy) {
      const words = copy.trim().split(/\s+/u);
      const flags = [];
      while (words[0]?.startsWith("--")) {
        flags.push(words[0]);
        words.shift();
      }
      if (flags.some((flag) => flag.startsWith("--from="))) {
        continue;
      }
      if (
        words.length < 2 ||
        !flags.every((flag) => /^--(?:chmod|chown)=\S+$/u.test(flag)) ||
        !words.every((word) => /^[\w./-]+$/u.test(word))
      ) {
        return null;
      }
      for (const word of words.slice(0, -1)) {
        const source = word.replace(/^\.?\//u, "").replace(/\/$/u, "");
        if (!source || source === "." || source.split("/").includes("..")) {
          return null;
        }
        sources.push(source);
      }
    }
    if (hasContextMount(line)) {
      return null;
    }
  }
  return sources;
};

const withoutCiScripts = ({ scripts, ...rest }: Manifest) => ({
  ...rest,
  scripts: Object.keys(scripts ?? {}).some((name) =>
    /^(?:preinstall|install|postinstall|prepublish|preprepare|prepare|postprepare)$/u.test(
      name
    )
  )
    ? scripts
    : Object.fromEntries(
        Object.entries(scripts ?? {}).filter(([name]) => !ciScript.test(name))
      ),
});

// Entries added to or removed from the root `workspaces` list concern only the
// images that copy that manifest. Globs and other root changes stay shared.
const changedRootWorkspaces = (before: Manifest, after: Manifest) => {
  const { workspaces: oldList, ...oldManifest } = withoutCiScripts(before);
  const { workspaces: newList, ...newManifest } = withoutCiScripts(after);
  if (!isDeepStrictEqual(oldManifest, newManifest)) {
    return null;
  }
  if (!(Array.isArray(oldList) && Array.isArray(newList))) {
    return isDeepStrictEqual(oldList, newList) ? [] : null;
  }
  const changed: string[] = [
    ...oldList.filter((path) => !newList.includes(path)),
    ...newList.filter((path) => !oldList.includes(path)),
  ];
  return changed.some((path) => /[!*?[\]{}]/u.test(path)) ? null : changed;
};

// An added or removed workspace also adds or drops its own link in `packages`.
const withoutLinks = (lock: Lock, paths: string[]) => {
  const links = new Set<string>();
  for (const path of paths) {
    const name = lock.workspaces?.[path]?.name;
    if (
      !name ||
      !isDeepStrictEqual(lock.packages?.[name], [`${name}@workspace:${path}`])
    ) {
      return null;
    }
    links.add(name);
  }
  return Object.fromEntries(
    Object.entries(lock.packages ?? {}).filter(([name]) => !links.has(name))
  );
};

// Only workspace records and their links can be attributed to one image. Other
// resolutions live in `packages` and stay shared inputs, as does the root record.
export const changedLockWorkspaces = (before: Lock, after: Lock) => {
  const {
    workspaces: oldWorkspaces,
    packages: _oldPackages,
    ...oldMetadata
  } = before;
  const {
    workspaces: newWorkspaces,
    packages: _newPackages,
    ...newMetadata
  } = after;
  if (
    before.lockfileVersion !== 2 ||
    !oldWorkspaces ||
    !newWorkspaces ||
    !isDeepStrictEqual(oldMetadata, newMetadata)
  ) {
    return null;
  }
  const changed = [
    ...new Set([...Object.keys(oldWorkspaces), ...Object.keys(newWorkspaces)]),
  ].filter(
    (path) => !isDeepStrictEqual(oldWorkspaces[path], newWorkspaces[path])
  );
  const oldPackages = withoutLinks(
    before,
    changed.filter((path) => !Object.hasOwn(newWorkspaces, path))
  );
  const newPackages = withoutLinks(
    after,
    changed.filter((path) => !Object.hasOwn(oldWorkspaces, path))
  );
  return !changed.includes("") &&
    oldPackages &&
    newPackages &&
    isDeepStrictEqual(oldPackages, newPackages)
    ? changed
    : null;
};

const compare = <T, R>(
  paths: string[],
  path: string,
  readAt: ReadAt,
  compareJson: (before: T, after: T) => R,
  parse: (text: string) => unknown = JSON.parse
): R | null => {
  if (paths.includes(path)) {
    try {
      const before = readAt("base", path);
      const after = readAt("head", path);
      if (before === undefined || after === undefined) {
        return null;
      }
      return compareJson(parse(before) as T, parse(after) as T);
    } catch {
      return null;
    }
  }
  return null;
};

export const selectImages = (
  images: Image[],
  paths: string[] | null,
  readAt: ReadAt
) => {
  if (paths === null || paths.includes(".dockerignore")) {
    return images;
  }
  const rootWorkspaces = compare(
    paths,
    rootManifest,
    readAt,
    changedRootWorkspaces
  );
  // bun.lock is JSON with trailing commas, which the YAML parser accepts.
  const lockWorkspaces = compare(
    paths,
    lockfile,
    readAt,
    changedLockWorkspaces,
    YAML.parse
  );
  return images.filter(({ dir, dockerfile, customIgnore }) => {
    const inputs = sourcesFor(dockerfile);
    return paths.some((path) => {
      if (
        path === `${dir}/Dockerfile` ||
        path === `${dir}/Dockerfile.dockerignore`
      ) {
        return true;
      }
      if (inputs === null) {
        return true;
      }
      if (!customIgnore && excluded.test(path)) {
        return false;
      }
      let workspaces: string[] | null = null;
      if (path === rootManifest) {
        workspaces = rootWorkspaces;
      } else if (path === lockfile) {
        workspaces = lockWorkspaces;
      }
      if (workspaces) {
        return (
          inputs.includes(path) &&
          workspaces.some((workspace) =>
            inputs.some((source) => within(`${workspace}/package.json`, source))
          )
        );
      }
      return inputs.some((source) => within(path, source));
    });
  });
};

const imageScope = Effect.fnUntraced(function* imageScope(
  cwd: string,
  base: string | undefined,
  outputPath?: string,
  release?: ReleaseBase
) {
  const git = (...args: string[]) => runCommand("git", args, { cwd });
  const paths = base
    ? yield* git(
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        base,
        "HEAD",
        "--"
      ).pipe(
        Effect.map((output) => output.split("\0").filter(Boolean)),
        Effect.catch(() =>
          Console.warn("Base diff unavailable; rebuilding all images").pipe(
            Effect.as(null)
          )
        )
      )
    : null;
  const fs = yield* FileSystem.FileSystem;
  const dockerfiles = yield* fs.glob(
    ["apps/*/Dockerfile", "images/*/Dockerfile"],
    { root: cwd }
  );
  const images = yield* Effect.forEach(dockerfiles.toSorted(), (path) =>
    Effect.all({
      customIgnore: fs.exists(`${cwd}/${path}.dockerignore`),
      dir: Effect.succeed(path.slice(0, -"/Dockerfile".length)),
      dockerfile: fs.readFileString(`${cwd}/${path}`),
    })
  );
  const manifests = new Map<string, string>();
  if (base && paths && !paths.includes(".dockerignore")) {
    for (const path of [rootManifest, lockfile]) {
      if (!paths.includes(path)) {
        continue;
      }
      const before = yield* Effect.result(git("show", `${base}:${path}`));
      if (before._tag === "Failure") {
        continue;
      }
      const after = yield* Effect.result(git("show", `HEAD:${path}`));
      if (after._tag === "Success") {
        manifests.set(`base:${path}`, before.success);
        manifests.set(`head:${path}`, after.success);
      }
    }
  }
  const withName = ({ dir }: Image) => ({
    dir,
    name: dir.replace(/^(?:apps|images)\//u, ""),
  });
  const selected = selectImages(images, paths, (ref, path) =>
    manifests.get(`${ref}:${path}`)
  ).map(withName);
  const json = yield* Schema.encodeEffect(imageSelection)(selected);
  yield* Console.log(json);
  if (outputPath !== undefined) {
    yield* fs.writeFileString(outputPath, `images=${json}\n`, { flag: "a" });
    if (release) {
      const all = yield* Schema.encodeEffect(imageSelection)(
        images.map(withName)
      );
      yield* fs.writeFileString(
        outputPath,
        `all_images=${all}\nrelease_base=${base ?? ""}\nrelease_base_record=${release.record ?? ""}\n`,
        { flag: "a" }
      );
    }
  }
});

class MissingImageScopeOutput extends Data.TaggedError(
  "MissingImageScopeOutput"
)<{
  readonly message: string;
}> {}

interface ReleaseBase {
  readonly sha?: string | undefined;
  readonly record?: string | undefined;
}

export const resolveReleaseBase = Effect.fnUntraced(
  function* resolveReleaseBase<E, R>(
    cwd: string,
    event: string | undefined,
    exec: (
      command: string,
      args: string[],
      options: { cwd: string }
    ) => Effect.Effect<string, E, R>
  ) {
    if (!eligibleCiEvents.has(event ?? "")) {
      return yield* Effect.die(
        "Image release must follow a trusted main CI event"
      );
    }
    const git = (...args: string[]) => exec("git", args, { cwd });
    const cutoff = (yield* git(
      "log",
      "--first-parent",
      "-1",
      "--diff-filter=A",
      "--format=%H",
      "HEAD",
      "--",
      releaseWorkflow
    )).trim();
    if (!commitSha.test(cutoff)) {
      return yield* Effect.die("No release cutover found on this commit");
    }
    if (event !== "push") {
      return {};
    }
    const githubRuns = (
      workflow: string,
      fields: string,
      workflowEvent?: string
    ) =>
      exec(
        "gh",
        [
          "run",
          "list",
          "--workflow",
          workflow,
          "--branch",
          "main",
          ...(workflowEvent
            ? ["--event", workflowEvent]
            : ["--status", "success"]),
          "--limit",
          "100",
          "--json",
          fields,
        ],
        { cwd }
      );
    const releases = yield* Schema.decodeEffect(releaseRuns)(
      yield* githubRuns(
        "release.yaml",
        "attempt,conclusion,databaseId,displayTitle,status",
        "workflow_run"
      )
    );
    const successful = new Map<string, string>();
    for (const run of releases.toSorted(
      (a, b) => b.databaseId - a.databaseId || b.attempt - a.attempt
    )) {
      const sha = releaseTitle.exec(run.displayTitle)?.groups?.sha;
      if (
        sha &&
        !successful.has(sha) &&
        run.status === "completed" &&
        run.conclusion === "success"
      ) {
        successful.set(sha, `release-${sha}-${run.databaseId}-${run.attempt}`);
      }
    }
    const lineage = (yield* git("rev-list", "--first-parent", "HEAD"))
      .trim()
      .split("\n");
    const cutoverIndex = lineage.indexOf(cutoff);
    if (cutoverIndex === -1) {
      return yield* Effect.die(
        "Release cutover is not in first-parent history"
      );
    }
    const base = lineage
      .slice(0, cutoverIndex + 1)
      .find((sha) => successful.has(sha));
    if (base) {
      return { record: successful.get(base), sha: base };
    }
    const legacy = yield* Schema.decodeEffect(successfulCiRuns)(
      yield* githubRuns("ci.yaml", "headSha,event")
    );
    const legacyGreen = new Set(
      legacy
        .filter((run) => eligibleCiEvents.has(run.event))
        .map(({ headSha }) => headSha)
    );
    return {
      sha: lineage.slice(cutoverIndex + 1).find((sha) => legacyGreen.has(sha)),
    };
  }
);

export const runImageScope = Effect.fnUntraced(function* runImageScope(
  cwd: string,
  args: readonly string[],
  outputPath: string | undefined,
  releaseEvent?: string
) {
  const [command, base] = args;
  if (command === "--github-output") {
    if (!outputPath) {
      return yield* new MissingImageScopeOutput({
        message: "GITHUB_OUTPUT is required",
      });
    }
    if (base === "--release") {
      const release = yield* resolveReleaseBase(cwd, releaseEvent, runCommand);
      return yield* imageScope(cwd, release.sha, outputPath, release);
    }
    return yield* imageScope(cwd, base, outputPath);
  }
  return yield* imageScope(cwd, command);
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    runImageScope(
      process.cwd(),
      process.argv.slice(2),
      process.env.GITHUB_OUTPUT,
      process.env.CI_EVENT
    ).pipe(Effect.provide(NodeServices.layer))
  );
}
