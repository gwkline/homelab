// The fixture world's namespaces, in the catalog's shape: the namespaces
// this cluster actually runs (deploy/namespaces) with the Pod Security
// labels their manifests declare. The namespace kind's fixtures live
// beside the domain fixture types, so this file is the namespace half of
// the catalog.
import type { FixtureNamespace } from "../types.ts";

export const NAMESPACES: readonly FixtureNamespace[] = [
  {
    created: "2026-11-19T18:24:07Z",
    name: "agents",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
  {
    created: "2026-10-07T18:18:41Z",
    name: "kube-system",
    phase: "Active",
    podSecurity: {
      audit: null,
      enforce: "privileged",
      warn: null,
    },
  },
  {
    created: "2026-11-06T09:12:55Z",
    name: "cosign-system",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "baseline",
      warn: "restricted",
    },
  },
  {
    created: "2026-11-24T07:03:20Z",
    name: "sandbox",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
];
