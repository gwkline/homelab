import { Effect } from "effect";

import type { HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

export type RebuildPhase = "cluster" | "manual" | "all";

export const parseRebuildArgs = (
  args: readonly string[]
): Effect.Effect<RebuildPhase, HostOpsError> => {
  if (args.length === 0) {
    return Effect.succeed("all");
  }
  const [flag, phase] = args;
  if (
    args.length === 2 &&
    flag === "--phase" &&
    (phase === "cluster" || phase === "manual" || phase === "all")
  ) {
    return Effect.succeed(phase);
  }
  return Effect.fail(
    hostOpsError("usage", "usage: rebuild-check [--phase cluster|manual|all]")
  );
};

// Extract the second CIDR (the node IP) from the headlamp-kube-api NetworkPolicy
// rendered by `kubectl kustomize deploy/policies/base`.
export const extractHeadlampNodeIp = (renderedYaml: string): string => {
  let inPolicy = false;
  let cidrCount = 0;
  for (const line of renderedYaml.split(/\r?\n/u)) {
    if (line.includes("name: headlamp-kube-api")) {
      inPolicy = true;
    }
    if (inPolicy && line.includes("cidr:")) {
      cidrCount += 1;
      if (cidrCount === 2) {
        const after = line.replace(/^.*cidr:\s*/u, "");
        return after.replace(/\/.*$/u, "").trim();
      }
    }
  }
  return "";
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
