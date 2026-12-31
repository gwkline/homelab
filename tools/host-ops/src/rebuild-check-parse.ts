import { Effect } from "effect";

import type { HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

export type RebuildPhase = "nodes" | "cluster" | "manual" | "all";
export type RebuildScope = "full" | "core";

interface RebuildArgs {
  readonly phase: RebuildPhase;
  readonly scope: RebuildScope;
}

export const parseRebuildArgs = (
  args: readonly string[]
): Effect.Effect<RebuildArgs, HostOpsError> => {
  let phase: RebuildPhase | undefined;
  let scope: RebuildScope | undefined;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (
      flag === "--phase" &&
      phase === undefined &&
      (value === "nodes" ||
        value === "cluster" ||
        value === "manual" ||
        value === "all")
    ) {
      phase = value;
    } else if (
      flag === "--scope" &&
      scope === undefined &&
      (value === "full" || value === "core")
    ) {
      scope = value;
    } else {
      return Effect.fail(
        hostOpsError(
          "usage",
          "usage: rebuild-check [--phase nodes|cluster|manual|all] [--scope full|core]"
        )
      );
    }
  }
  return Effect.succeed({ phase: phase ?? "all", scope: scope ?? "full" });
};

export const extractApiEgressNodeIps = (
  renderedYaml: string
): readonly string[] => {
  const policy = renderedYaml
    .split(/^---\s*$/mu)
    .find(
      (doc) =>
        /^kind: NetworkPolicy$/mu.test(doc) &&
        /^ {4}homelab\.gwkline\.io\/kube-api-egress: "true"$/mu.test(doc)
    );
  return [...(policy?.matchAll(/^\s*cidr: (?<ip>[\d.]+)\/32\s*$/gmu) ?? [])]
    .slice(1)
    .map((match) => match.groups?.ip ?? "");
};

// Filter `kubectl diff` output: keep +/- diff lines except image and generation
// lines (which the deployer legitimately updates to resolved digests).
export const extractManifestDrift = (diffOut: string): readonly string[] => {
  const drift: string[] = [];
  for (const line of diffOut.split(/\r?\n/u)) {
    if (!/^[+-] /u.test(line)) {
      continue;
    }
    if (/^[+-] +(?:- )?"?(?:image|generation)"?: /u.test(line)) {
      continue;
    }
    drift.push(line);
  }
  return drift;
};

// Extract unique `kind/namespace/name` keys from multi-document YAML rendered by
// `kubectl kustomize`.
export const extractRenderedKeys = (
  renderedYaml: string
): ReadonlySet<string> => {
  const keys = new Set<string>();
  let kind = "";
  let name = "";
  let namespace = "";
  let inMeta = false;

  const flush = (): void => {
    if (kind.length > 0) {
      keys.add(`${kind}/${namespace}/${name}`);
    }
    kind = "";
    name = "";
    namespace = "";
    inMeta = false;
  };

  for (const line of renderedYaml.split(/\r?\n/u)) {
    if (line.startsWith("---")) {
      flush();
      continue;
    }
    if (line.startsWith("kind:")) {
      kind = line.slice("kind:".length).trim().split(/\s+/u)[0] ?? "";
      continue;
    }
    if (line.length > 0 && !line.startsWith(" ")) {
      inMeta = line.startsWith("metadata:");
      continue;
    }
    if (inMeta && name.length === 0 && line.startsWith("  name:")) {
      name = line.slice("  name:".length).trim().split(/\s+/u)[0] ?? "";
      continue;
    }
    if (inMeta && namespace.length === 0 && line.startsWith("  namespace:")) {
      namespace =
        line.slice("  namespace:".length).trim().split(/\s+/u)[0] ?? "";
    }
  }
  flush();
  return keys;
};

export const EXCLUDED_ORPHAN_KINDS: ReadonlySet<string> = new Set([
  "events",
  "events.events.k8s.io",
  "pods",
  "jobs.batch",
  "replicasets.apps",
  "endpoints",
  "endpointslices.discovery.k8s.io",
  "controllerrevisions.apps",
  "leases.coordination.k8s.io",
  "componentstatuses",
]);

export const filterOrphanKinds = (apiResourcesStdout: string): string =>
  apiResourcesStdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !EXCLUDED_ORPHAN_KINDS.has(line))
    .join(",");

export const parseUnownedLiveKeys = (stdout: string): readonly string[] => {
  const keys = new Set<string>();
  for (const raw of stdout.split(/\r?\n/u)) {
    const parts = raw.trim().split(/\s+/u).filter(Boolean);
    if (parts.length === 1 && parts[0] !== undefined) {
      keys.add(parts[0]);
    }
  }
  return [...keys].toSorted();
};
