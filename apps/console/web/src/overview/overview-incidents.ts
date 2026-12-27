// Pure reduction of observations into one incident per cause. A symptom only
// folds into a machine's incident when placement shows it lives there.
import type { ReachabilityEvidence } from "@homelab/api/reachability";
import { reachabilityChecks } from "@homelab/api/reachability";
import type { Machine } from "@homelab/domain/machine";
import { machineState } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";

import { AppRoute } from "../registry/routes.ts";
import type { Finding } from "./overview-health.ts";

export interface AffectedItem {
  readonly name: string;
  readonly detail: string;
}

export interface Incident extends Finding {
  readonly affected: readonly AffectedItem[];
  readonly lastSeen: string | null;
}

type Pod = Pick<PodSummary, "name" | "namespace" | "nodeName"> & {
  readonly owners?:
    | readonly { readonly kind: string; readonly name: string }[]
    | undefined;
};

interface Replicated {
  readonly name: string;
  readonly namespace: string;
  readonly desiredReplicas: number;
  readonly readyReplicas?: number | undefined;
}

interface Placement {
  readonly deployments: readonly Replicated[];
  readonly pods: readonly Pod[];
  readonly replicaSets: readonly {
    readonly name: string;
    readonly namespace: string;
    readonly owner?: string | null;
  }[];
  readonly statefulSets?: readonly Replicated[] | undefined;
}

export interface IncidentInput {
  readonly findings: readonly Finding[];
  readonly machines: readonly Pick<Machine, "conditions" | "name" | "ready">[];
  readonly workloads: Placement | null;
  readonly ingresses: readonly {
    readonly ingress: { readonly name: string; readonly namespace: string };
    readonly proxyGroup?: string | undefined;
    readonly routes: readonly { readonly service: string }[];
  }[];
  readonly services: readonly {
    readonly service: { readonly name: string; readonly namespace: string };
    readonly pods: readonly { readonly nodeName: string | null }[];
  }[];
  readonly routes: readonly Pick<ReachabilityEvidence, "checkId" | "state">[];
}

interface Workload {
  readonly name: string;
  readonly namespace: string;
  readonly desired: number;
  readonly ready: number | undefined;
  readonly pods: readonly Pod[];
}

const workloadsOf = (
  watch: IncidentInput["workloads"]
): readonly Workload[] => {
  if (!watch) {
    return [];
  }
  const owned = (namespace: string, kind: string, names: Set<string>) =>
    watch.pods.filter(
      (pod) =>
        pod.namespace === namespace &&
        pod.owners?.some(
          (owner) => owner.kind === kind && names.has(owner.name)
        )
    );
  return [
    ...watch.deployments.map((app) => ({
      desired: app.desiredReplicas,
      name: app.name,
      namespace: app.namespace,
      pods: owned(
        app.namespace,
        "ReplicaSet",
        new Set(
          watch.replicaSets
            .filter(
              (set) => set.namespace === app.namespace && set.owner === app.name
            )
            .map((set) => set.name)
        )
      ),
      ready: app.readyReplicas,
    })),
    ...(watch.statefulSets ?? []).map((app) => ({
      desired: app.desiredReplicas,
      name: app.name,
      namespace: app.namespace,
      pods: owned(app.namespace, "StatefulSet", new Set([app.name])),
      ready: app.readyReplicas,
    })),
  ];
};

// Ready replicas elsewhere say nothing about these, so two copies on one
// machine are not machine redundancy.
export const redundancyRisks = (
  watch: IncidentInput["workloads"]
): readonly AffectedItem[] =>
  workloadsOf(watch).flatMap(({ desired, name, namespace, pods }) => {
    const nodes = new Set(
      pods.flatMap((pod) => (pod.nodeName ? [pod.nodeName] : []))
    );
    const [node] = nodes;
    return desired > 1 && pods.length > 1 && nodes.size === 1
      ? [
          {
            detail: `${pods.length} copies all on ${node} · no machine redundancy`,
            name: `${namespace}/${name}`,
          },
        ]
      : [];
  });

// Proxy pods are ts-<ingress>-<suffix>-0, or <ProxyGroup>-<ordinal> if shared.
const proxiesOf = (
  ingress: string,
  group: string | undefined,
  pods: readonly Pod[]
) => {
  const prefix = group === undefined ? `ts-${ingress}-` : `${group}-`;
  const suffix = group === undefined ? /^[a-z0-9]{5}-0$/u : /^\d+$/u;
  return pods.filter(
    (pod) =>
      pod.namespace === "tailscale" &&
      pod.name.startsWith(prefix) &&
      suffix.test(pod.name.slice(prefix.length))
  );
};

const routesOn = (
  node: string,
  down: ReadonlySet<string>,
  input: IncidentInput
): readonly AffectedItem[] =>
  input.ingresses.flatMap(({ ingress, proxyGroup, routes }) => {
    const proxies = proxiesOf(
      ingress.name,
      proxyGroup,
      input.workloads?.pods ?? []
    );
    const backends = input.services
      .filter(
        ({ service }) =>
          service.namespace === ingress.namespace &&
          routes.some((route) => route.service === service.name)
      )
      .flatMap(({ pods }) => pods);
    const backendDown =
      backends.length > 0 && backends.every((pod) => pod.nodeName === node);
    // Only a replica placed on a live machine keeps the route reachable.
    const proxyDown =
      proxies.some((pod) => pod.nodeName === node) &&
      proxies.every((pod) => !pod.nodeName || down.has(pod.nodeName));
    if (!backendDown && !proxyDown) {
      return [];
    }
    const elsewhere = backends.some(
      (pod) => pod.nodeName && !down.has(pod.nodeName)
    );
    let detail = "Backend is on this machine";
    if (proxyDown) {
      detail = elsewhere
        ? "Proxy stranded here; backend runs elsewhere"
        : "Proxy is on this machine";
    }
    return [{ detail, name: `${ingress.namespace}/${ingress.name}` }];
  });

const routeFailures = (routes: IncidentInput["routes"]) =>
  routes.flatMap((evidence) => {
    const check = reachabilityChecks.find(
      (item) => item.id === evidence.checkId
    );
    return check &&
      !["ok", "auth-required", "stale", "not-probed"].includes(
        evidence.state
      ) &&
      !["evidence-unavailable", "vantage-unavailable"].includes(evidence.state)
      ? [
          {
            ...evidence,
            label: check.label,
            service: `${check.service.namespace}/${check.service.name}`,
          },
        ]
      : [];
  });

export const reduceIncidents = (input: IncidentInput): Incident[] => {
  const down = input.machines.filter((machine) => !machine.ready);
  const downNames = new Set(down.map((machine) => machine.name));
  const workloads = workloadsOf(input.workloads);
  const failures = routeFailures(input.routes);
  const absorbed = new Set<string>();
  const causes = down.map((machine): Incident => {
    // Every missing copy must be placed here for the machine to explain it.
    const apps = workloads.filter(({ desired, pods, ready }) => {
      const here = pods.filter((pod) => pod.nodeName === machine.name).length;
      return here > 0 && here >= desired - (ready ?? 0);
    });
    const affected = [
      ...routesOn(machine.name, downNames, input),
      ...apps.map(({ name, namespace }) => ({
        detail: "App placed on this machine",
        name: `${namespace}/${name}`,
      })),
    ];
    for (const item of affected) {
      absorbed.add(item.name);
    }
    const probed = failures.filter((failure) =>
      affected.some((item) => item.name === failure.service)
    );
    for (const failure of probed) {
      absorbed.add(`${failure.service} ${failure.label}`);
    }
    const condition = machine.conditions?.find((item) => item.type === "Ready");
    const state = machineState(machine);
    return {
      affected: [
        ...affected,
        ...probed.map((failure) => ({
          detail: `${failure.label} check failed from the probe`,
          name: failure.service,
        })),
      ],
      detail: affected.length
        ? `${state} · ${affected.length} affected`
        : state,
      href: AppRoute.Machine.href({ params: { name: machine.name } }),
      kind: "Machine",
      lastSeen: condition?.lastTransitionTime ?? null,
      name: machine.name,
      // With nothing placed on it, a silent node is only an awaited update.
      unknown: state === "Readiness unknown" && affected.length === 0,
    };
  });
  const separate = input.findings.filter(
    (finding) =>
      !(finding.kind === "Machine" && downNames.has(finding.name)) &&
      !(finding.kind === "App" && absorbed.has(finding.name))
  );
  const known = new Set(separate.map((finding) => finding.name));
  // Deployments already have findings; a stopped StatefulSet needs its own.
  const stateful = (input.workloads?.statefulSets ?? []).flatMap((app) => {
    const name = `${app.namespace}/${app.name}`;
    const ready = app.readyReplicas ?? 0;
    return ready < app.desiredReplicas &&
      !absorbed.has(name) &&
      !known.has(name)
      ? [
          {
            detail: `${ready} of ${app.desiredReplicas} ready`,
            href: AppRoute.Workloads.href({
              params: { "*": `${app.namespace}/StatefulSet/${app.name}` },
            }),
            kind: "App",
            name,
            unknown: false,
          },
        ]
      : [];
  });
  const unreached = failures
    .filter((item) => !absorbed.has(`${item.service} ${item.label}`))
    .map((item) => ({
      detail: `${item.label} check failed`,
      href: AppRoute.Uptime.href({}),
      kind: "Route",
      name: item.service,
      unknown: false,
    }));
  return [
    ...causes,
    ...[...separate, ...stateful, ...unreached].map((finding) => ({
      ...finding,
      affected: [],
      lastSeen: null,
    })),
  ].toSorted((a, b) => Number(a.unknown) - Number(b.unknown));
};
