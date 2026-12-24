import { Array as Arr, pipe } from "effect";

// The images this repo publishes, named the way GHCR stores them. The shell
// script found them with three directory globs, so the depth is exact: a
// Dockerfile nested deeper is a different (or not yet published) package and
// is not included.
const APP = /^apps\/[^/]+\/Dockerfile$/u;
const FACTORY = /^apps\/factory\/[^/]+\/Dockerfile$/u;
const IMAGE = /^images\/[^/]+\/Dockerfile$/u;

// `${dir#*/}` in the script: drop the first path segment, so apps/factory/x
// becomes homelab/factory/x and images/x becomes homelab/x.
const nameOf = (file: string): string => {
  const dir = file.replace(/\/Dockerfile$/u, "");
  return `homelab/${dir.slice(dir.indexOf("/") + 1)}`;
};

const collect = (
  files: readonly string[],
  pattern: RegExp
): readonly string[] =>
  pipe(
    files,
    Arr.filter((file) => pattern.test(file)),
    Arr.map(nameOf),
    (names) => names.toSorted()
  );

// The order is the script's: every apps/* image, then every
// apps/factory/* image, then every images/* image. A package that matches
// two paths (the same name under apps and images) stays twice, because the
// plan and the delete walk both visited it twice.
export const discoverPackages = (
  files: readonly string[]
): readonly string[] => [
  ...collect(files, APP),
  ...collect(files, FACTORY),
  ...collect(files, IMAGE),
];
