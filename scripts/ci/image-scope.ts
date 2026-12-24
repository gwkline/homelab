import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

interface Image {
  customIgnore?: boolean;
  dir: string;
  dockerfile: string;
}

type ReadAt = (ref: "base" | "head", path: string) => string;
type Manifest = Record<string, unknown> & { scripts?: Record<string, string> };
type Lock = Record<string, unknown> & {
  lockfileVersion?: number;
  packages?: Record<string, { link?: boolean; resolved?: string }>;
};

const rootManifest = "package.json";
const lockfile = "package-lock.json";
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

const changedLockWorkspaces = (before: Lock, after: Lock) => {
  const { packages: oldPackages, ...oldMetadata } = before;
  const { packages: newPackages, ...newMetadata } = after;
  if (
    before.lockfileVersion !== 3 ||
    !oldPackages ||
    !newPackages ||
    !isDeepStrictEqual(oldMetadata, newMetadata)
  ) {
    return null;
  }
  const workspaces = new Set();
  // Only unchanged local links prove a record is workspace-local. Resolutions
  // and hoisting changes elsewhere in the lockfile stay shared inputs.
  for (const [path, entry] of Object.entries(oldPackages)) {
    if (
      entry.link &&
      entry.resolved &&
      isDeepStrictEqual(entry, newPackages[path])
    ) {
      workspaces.add(entry.resolved);
    }
  }
  const changed = [
    ...new Set([...Object.keys(oldPackages), ...Object.keys(newPackages)]),
  ].filter((path) => !isDeepStrictEqual(oldPackages[path], newPackages[path]));
  return changed.every((path) => workspaces.has(path)) ? changed : null;
};

const compare = <T, R>(
  paths: string[],
  path: string,
  readAt: ReadAt,
  compareJson: (before: T, after: T) => R
): R | null => {
  if (paths.includes(path)) {
    try {
      return compareJson(
        JSON.parse(readAt("base", path)) as T,
        JSON.parse(readAt("head", path)) as T
      );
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
  const onlyCiScripts = compare(
    paths,
    rootManifest,
    readAt,
    (before: Manifest, after: Manifest) =>
      isDeepStrictEqual(withoutCiScripts(before), withoutCiScripts(after))
  );
  const lockWorkspaces = compare(
    paths,
    lockfile,
    readAt,
    changedLockWorkspaces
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
      if (
        (!customIgnore && excluded.test(path)) ||
        (path === rootManifest && onlyCiScripts)
      ) {
        return false;
      }
      if (path === lockfile && lockWorkspaces) {
        return (
          inputs.includes(lockfile) &&
          lockWorkspaces.some((workspace) =>
            inputs.some((source) => within(`${workspace}/package.json`, source))
          )
        );
      }
      return inputs.some((source) => within(path, source));
    });
  });
};

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf-8" });

if (import.meta.main) {
  const [base] = process.argv.slice(2);
  let paths: string[] | null = null;
  if (base) {
    try {
      paths = git(
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        base,
        "HEAD",
        "--"
      )
        .split("\0")
        .filter(Boolean);
    } catch {
      console.warn("Base diff unavailable; rebuilding all images");
    }
  }
  const images = globSync([
    "apps/*/Dockerfile",
    "apps/factory/*/Dockerfile",
    "images/*/Dockerfile",
  ])
    .toSorted()
    .map((path) => ({
      customIgnore: existsSync(`${path}.dockerignore`),
      dir: path.slice(0, -"/Dockerfile".length),
      dockerfile: readFileSync(path, "utf-8"),
    }));
  const selected = selectImages(images, paths, (ref, path) =>
    git("show", `${ref === "base" ? base : "HEAD"}:${path}`)
  ).map(({ dir }) => ({ dir, name: dir.replace(/^(?:apps|images)\//u, "") }));
  console.log(JSON.stringify(selected));
}
