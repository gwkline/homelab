import path from "node:path";

import { Predicate } from "effect";
import YAML from "yaml";

const inRenderTree = (file: string) =>
  file.startsWith("clusters/") || file.startsWith("deploy/");

const kustomizationName = /(?:^|\/)(?:kustomization\.ya?ml|Kustomization)$/u;
const references = ["bases", "components", "resources"] as const;
const localReference =
  /^(?:\.\.\/)*(?!\.{1,2}(?:\/|$))[a-zA-Z0-9._-]+(?:\/(?!\.{1,2}(?:\/|$))[a-zA-Z0-9._-]+)*$/u;
const supportedKeys = new Set([
  ...references,
  "apiVersion",
  "configMapGenerator",
  "images",
  "kind",
  "labels",
  "namespace",
  "patches",
  "replacements",
]);

export const renderTreeIndex = (entries: readonly string[]) => {
  const directories = new Set<string>();
  const files = new Set<string>();
  const configs: string[] = [];
  for (const entry of entries) {
    const match = /^100(?:644|755) [0-9a-f]+ 0\t(?<file>.+)$/su.exec(entry);
    const file = match?.groups?.file;
    if (file === undefined) {
      return null;
    }
    if (inRenderTree(file)) {
      files.add(file);
      for (
        let dir = path.posix.dirname(file);
        dir !== "." && !directories.has(dir);
        dir = path.posix.dirname(dir)
      ) {
        directories.add(dir);
      }
      if (kustomizationName.test(file)) {
        configs.push(file);
      }
    }
  }
  return configs.length > 0 ? { configs, directories, files } : null;
};

export const hasLocalRenderInputs = (
  config: string,
  content: string,
  index: NonNullable<ReturnType<typeof renderTreeIndex>>
) => {
  // Default Kustomize load restrictions keep individual files in their root.
  // Directory references can cross roots; reject unknown keys and inputs
  // outside the tracked render trees so scoping always falls back to a build.
  const data: unknown = YAML.parse(content);
  if (
    !Predicate.isObject(data) ||
    Object.keys(data).some((key) => !supportedKeys.has(key))
  ) {
    return false;
  }
  return references.every((key) => {
    const values = data[key];
    return (
      values === undefined ||
      (Array.isArray(values) &&
        values.every((value: unknown) => {
          if (typeof value !== "string" || !localReference.test(value)) {
            return false;
          }
          const target = path.posix.join(path.posix.dirname(config), value);
          return index.files.has(target) || index.directories.has(target);
        }))
    );
  });
};
